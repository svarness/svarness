import {
	max_view_data_bytes,
	max_view_items,
	max_view_nodes,
	prepare_view,
	view_name_problem,
	type ChatMessage,
	type JsonValue,
	type ToolOutcome,
	type ViewPort,
	type ViewRunner,
} from '@svarness/domain';
import { view_marker } from './markers.ts';
import { error_text, failed_tool } from './tool-failure.ts';

export const max_views = 8;

export function view_data(json: string) {
	const bytes = new TextEncoder().encode(json).length;

	if (bytes > max_view_data_bytes)
		return {
			error: `View data is ${bytes} bytes; the limit is ${max_view_data_bytes}. Return less.`,
		};
	const kept: JsonValue = JSON.parse(json);

	return { bytes, kept };
}

export async function create_view(
	runner: ViewRunner,
	reply: ChatMessage,
	current: () => boolean,
	signal: AbortSignal,
	view: { name: string; script: string },
): Promise<ToolOutcome> {
	const { name, script } = view;
	const label = name.trim();
	const problem = view_name_problem(label);

	if (problem)
		return failed_tool(
			`Invalid view name: ${problem} Nothing was shown.`,
		);

	if ((reply.views?.length ?? 0) >= max_views)
		return failed_tool(
			`A reply holds at most ${max_views} views. Nothing was shown.`,
		);
	let data: unknown;

	try {
		data = await runner.run(script, signal);
	} catch (error) {
		signal.throwIfAborted();

		return failed_tool(
			`View script failed; nothing was shown: ${error_text(error).slice(0, 500)}`,
		);
	}

	signal.throwIfAborted();

	let json: string | undefined;

	try {
		json = JSON.stringify(data);
	} catch {
		json = undefined;
	}

	if (json === undefined)
		return failed_tool(
			'The view script must return a JSON value. Nothing was shown.',
		);
	const snapshot = view_data(json);

	if ('error' in snapshot)
		return failed_tool(snapshot.error + ' Nothing was shown.');
	const { bytes, kept } = snapshot;
	const prepared = prepare_view(kept);

	if (!prepared.ok)
		return failed_tool(
			`View rejected; nothing was shown. Fix these and call create_view again:\n${prepared.errors.map((e) => `- ${e}`).join('\n')}`,
		);

	if (!current()) throw new Error('This reply has ended.');
	reply.views ??= [];
	reply.views.push({ name: label, data: kept });
	reply.text += view_marker(reply.views.length - 1);

	const preview = json.length > 300 ? json.slice(0, 300) + '…' : json;

	const shown = `Showing view "${label}" in your reply (${bytes} bytes): ${preview}`;

	const text = prepared.cut
		? `${shown}\nThe view was cut: a view draws at most ${max_view_items} items in one list and ${max_view_nodes} nodes in all, and this one held more, so the user sees only the first ones and a note saying so. Call create_view again with a smaller view.`
		: shown;

	return { text, is_error: false };
}

export function view_port(
	runner: ViewRunner,
	at: () => ChatMessage,
	live: () => boolean,
	signal: AbortSignal,
): ViewPort {
	return {
		create: (name, script) => {
			const reply = at();

			return create_view(
				runner,
				reply,
				() => live() && reply === at(),
				signal,
				{ name, script },
			);
		},
	};
}
