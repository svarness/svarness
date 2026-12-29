import { watch_git_status, type GitSummary } from '@svarness/local';
import { report_value } from '@svarness/presentation';
import { createSubscriber } from 'svelte/reactivity';
import type { Settings } from '../settings/settings.svelte.ts';
import { border_label, clip_label } from '../status.ts';
import { string_width } from '../string-width.ts';
import { composer_title_room } from './index.ts';

export function composer_git(
	workspace: string | undefined,
	status: boolean,
	diff: boolean,
) {
	let current: GitSummary | undefined;

	const follow = createSubscriber((update) => {
		if (!workspace) return;
		const controller = new AbortController();
		void watch_git_status(
			workspace,
			{ status, diff },
			(summary) => {
				current = summary;
				update();
			},
			controller.signal,
		);

		return () => controller.abort();
	});

	return () => {
		follow();

		return current;
	};
}

function tone(style: string): 'accent' | 'muted' | 'text' {
	if (style === 'muted') return 'muted';

	return style === 'plain' ? 'text' : 'accent';
}

function indicators(counts: GitSummary['counts'], available: number) {
	if (!counts) return '';

	const parts = [
		counts.conflicts && `!${report_value(counts.conflicts)}`,
		counts.unstaged && `±${report_value(counts.unstaged)}`,
		counts.staged && `●${report_value(counts.staged)}`,
		counts.untracked && `?${report_value(counts.untracked)}`,
		counts.ahead && `↑${report_value(counts.ahead)}`,
		counts.behind && `↓${report_value(counts.behind)}`,
	];

	let suffix = '';

	for (const part of parts) {
		if (!part) continue;
		const next = `${suffix}\u00a0${part}`;

		if (string_width(next) > available) break;
		suffix = next;
	}

	return suffix;
}

export type GitPart = {
	text: string;
	tone: 'accent' | 'muted' | 'text' | 'success' | 'danger';
};

export function git_border(
	{ branch, counts, diff }: GitSummary,
	{ git_status, git_diff }: Pick<Settings, 'git_status' | 'git_diff'>,
	width: number,
) {
	let room = composer_title_room(width);

	const name =
		branch && git_status !== 'off' ? `⎇\u00a0${branch}` : '';

	const reserved = Math.min(string_width(name), 12);
	const parts: GitPart[] = [];

	if (diff && git_diff !== 'off') {
		const added = `+${report_value(diff.added)}`;
		const removed = `-${report_value(diff.removed)}`;
		const needed = added.length + removed.length + (name ? 2 : 1);

		if (needed <= room - reserved) {
			const colour = git_diff === 'colour';
			parts.push(
				{
					text: name ? added : `\u00a0${added}`,
					tone: colour ? 'success' : tone(git_diff),
				},
				{
					text: `\u00a0${removed}\u00a0`,
					tone: colour ? 'danger' : tone(git_diff),
				},
			);
			room -= needed;
		}
	}

	if (name) {
		const suffix = indicators(counts, room - reserved);
		const clipped = clip_label(name, room - string_width(suffix));
		const text = border_label(clipped + suffix, room);

		if (text) parts.unshift({ text, tone: tone(git_status) });
	}

	return parts;
}
