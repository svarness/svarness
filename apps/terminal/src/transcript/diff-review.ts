import type {
	ExtensionReply,
	ExtensionTool,
	HarnessApi,
} from '@svarness/domain/harness-api';
import type { ExtensionHost } from '../extensions/extension.ts';
import { DiffReview } from './preview.svelte.ts';
import { fenced_diffs, recorded } from './review-files.ts';

function entries_for(reply: ExtensionReply) {
	return [
		...(reply.changes ?? []).map(recorded),
		...fenced_diffs(reply.text),
	];
}

export function review_action(
	reply: ExtensionReply,
	open: (review: DiffReview) => void,
) {
	const entries = entries_for(reply);

	if (!entries.length) return;

	return {
		label: 'Review diff',
		badge: true,
		click: () => open(new DiffReview(entries)),
	};
}

export function review_tool(
	api: Pick<HarnessApi, 'session'>,
	get_review: () => ExtensionHost['review'],
): ExtensionTool {
	return {
		name: 'open_diff_review',
		description:
			'Show the user the latest assistant reply with recorded file edits or a fenced patch in a docked diff viewer. Uses session snapshots, not the current working tree. Optionally focus a file by path.',
		checked: true,
		parameters: {
			type: 'object',
			properties: {
				path: {
					type: 'string',
					description: 'Exact recorded file path to review.',
				},
			},
			additionalProperties: false,
		},
		async run({ path }, signal) {
			const open = get_review();

			if (!open)
				return {
					is_error: true,
					text: 'Diff review needs an interactive terminal.',
				};

			const history =
				api.session(signal)?.history({ changes: true }) ?? [];

			for (let i = history.length - 1; i >= 0; i--) {
				const reply = history[i];

				if (reply.role !== 'assistant') continue;
				const entries = entries_for(reply);

				if (!entries.length) continue;

				const index = path
					? entries.findIndex((entry) => entry.path === path)
					: 0;

				if (index < 0) continue;
				open(new DiffReview(entries, index), signal);

				return { text: 'Opened the selected reply in Diff Review.' };
			}

			return {
				is_error: true,
				text: 'No matching recorded edit or patch in the session.',
			};
		},
	};
}
