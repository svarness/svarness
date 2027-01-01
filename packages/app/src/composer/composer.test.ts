import { expect, test } from 'vite-plus/test';
import { string_width } from '../string-width.ts';
import { git_border } from './git.ts';
import {
	composer_box_height,
	composer_hint,
	composer_title,
	composer_title_room,
	hidden_lines,
} from './index.ts';

test('while replying, prompt for a follow-up instead of a suggestion', () => {
	expect(composer_hint(false, 'add an index')).toBe(
		'Add a follow-up…',
	);
});

test('short terminals keep one input row plus the two borders', () => {
	expect(composer_box_height(18, 1)).toBe(4);
	expect(composer_box_height(17, 1)).toBe(3);
	expect(composer_box_height(2, 40)).toBe(3);
});

test('the count above the caret is clamped after a resize', () => {
	expect(hidden_lines(40, 8, 12)).toEqual({ count: 12, above: true });
	expect(hidden_lines(20, 8, 18)).toEqual({ count: 12, above: true });
});

test('the title fits the border when the app switches padding', () => {
	expect(composer_title_room(44)).toBeLessThanOrEqual(44 - 2 - 6);
	expect(composer_title_room(64)).toBe(64 - 4 - 6);
});

test('the Git label fits whole counts, dropping zeroes and clipping the branch first', () => {
	const counts = {
		conflicts: 1,
		unstaged: 0,
		staged: 0,
		untracked: 2,
		ahead: 1_300,
		behind: 5,
	};

	const diff = { added: 19_653, removed: 5_957 };

	const label = (width: number) =>
		git_border(
			{ branch: 'feature/long-branch-name', counts, diff },
			{ git_status: 'accent', git_diff: 'colour' },
			width,
		)
			.map((part) => part.text)
			.join('')
			.replaceAll('\u00a0', ' ')
			.trim();

	expect(label(80)).toBe(
		'⎇ feature/long-branch-name !1 ?2 ↑1,300 ↓5 +19,653 -5,957',
	);
	expect(label(31)).toBe('⎇ feature/long… !1 ?2');
});

test('the title shows which way to scroll for hidden lines', () => {
	expect(composer_title('Ready', { count: 1, above: true }, 80)).toBe(
		'↑ 1 more line',
	);
	expect(
		composer_title('Ready', { count: 3, above: false }, 80),
	).toBe('↓ 3 more lines');
});

test('the border gives up the line count before the status', () => {
	const status = 'Running check… 4s  Esc to stop';
	const hidden = { count: 12, above: true };
	expect(composer_title(status, hidden, 80)).toBe(
		`${status}  │  ↑ 12 more lines`,
	);

	const cut = composer_title(status, hidden, 44);
	expect(cut).to_start_with(status);
	expect(cut.endsWith('…')).toBe(true);
	expect(string_width(cut)).toBeLessThanOrEqual(44 - 2 - 6);
});
