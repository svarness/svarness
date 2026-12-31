import type {
	ChangeRequest,
	ChatMessage,
	FileChange,
	ToolOutcome,
	WorkspaceWriter,
} from '@svarness/domain';
import { apply_edits } from '@svarness/domain';
import { change_marker } from '../markers.ts';
import { error_text, failed_tool } from '../tool-failure.ts';

type FileRequest =
	| ChangeRequest
	| { path: string; update(before: string | null): string };

function new_text(
	request: FileRequest,
	before: string | null,
	path: string,
): { text: string; error?: undefined } | { error: string } {
	if ('update' in request) return { text: request.update(before) };

	if ('contents' in request) return { text: request.contents };

	if (before === null)
		return {
			error: `${path} does not exist. Use write_file to create it.`,
		};

	return apply_edits(
		before,
		'edits' in request ? request.edits : [request],
		path,
	);
}

function change_text(
	request: FileRequest,
	before: string | null,
	path: string,
) {
	const after = new_text(request, before, path);

	if (after.error === undefined && after.text === before)
		return { error: `No change: ${path} already has that content.` };

	return after;
}

export async function run_change({
	writer,
	reply,
	request,
	signal,
}: {
	writer: WorkspaceWriter;
	reply: ChatMessage;
	request: FileRequest;
	signal: AbortSignal;
}): Promise<ToolOutcome> {
	let path = request.path;
	let before: string | null;

	try {
		({ path } = await writer.resolve(path, signal));
		before = await writer.snapshot(path, signal);
	} catch (error) {
		return failed_tool(`Cannot change ${path}: ${error_text(error)}`);
	}

	const after = change_text(request, before, path);

	if (after.error !== undefined) return failed_tool(after.error);
	signal.throwIfAborted();

	reply.changes ??= [];
	reply.changes.push({
		path,
		before,
		after: after.text,
		status: 'applying',
	});
	const change: FileChange = reply.changes.at(-1)!;
	reply.text += change_marker(reply.changes.length - 1);

	try {
		const outcome = await writer.write(
			path,
			before,
			after.text,
			signal,
		);

		change.status = outcome;

		if (outcome === 'stale')
			return failed_tool(
				`${path} changed on disk before the write. Nothing was written; read it again.`,
			);
	} catch (error) {
		change.status = 'failed';
		change.error = error_text(error);

		return failed_tool(`Writing ${path} failed: ${change.error}`);
	}

	return {
		text: before === null ? `Created ${path}.` : `Updated ${path}.`,
		is_error: false,
	};
}

export async function revert_change(
	writer: WorkspaceWriter,
	change: FileChange,
	signal: AbortSignal,
): Promise<'reverted' | 'stale' | 'failed'> {
	if (change.omitted) return 'failed';

	try {
		const outcome =
			change.before === null
				? await writer.remove(change.path, change.after, signal)
				: await writer.write(
						change.path,
						change.after,
						change.before,
						signal,
					);

		if (outcome === 'stale') return 'stale';
		change.status = 'reverted';

		return 'reverted';
	} catch {
		return 'failed';
	}
}

export type RevertSummary = {
	reverted: number;
	stale: string[];
	failed: string[];
};

export async function revert_all(
	writer: WorkspaceWriter,
	changes: readonly FileChange[],
	signal: AbortSignal,
): Promise<RevertSummary> {
	const summary: RevertSummary = {
		reverted: 0,
		stale: [],
		failed: [],
	};

	for (const change of [...changes].reverse()) {
		const outcome = await revert_change(writer, change, signal);

		if (outcome === 'reverted') summary.reverted++;
		else summary[outcome].push(change.path);
	}

	return summary;
}
