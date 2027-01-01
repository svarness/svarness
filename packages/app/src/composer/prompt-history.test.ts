import { expect, test } from 'vite-plus/test';
import { PromptHistory } from './prompt-history.ts';

const input = (plain_text: string) => ({
	plainText: plain_text,
	scrollY: 0,
	visualCursor: { visualRow: 0 },
	virtualLineCount: 1,
});

test('↑ skips blanks and repeats, ↓ returns to the draft and its caret', () => {
	const history = new PromptHistory(() => [
		'one',
		'two',
		'two',
		' ',
		'three',
	]);

	const up = (text: string) => history.recall('up', input(text), 2);

	const down = (text: string) =>
		history.recall('down', input(text), 0);

	expect(up('draft')).toEqual({ text: 'three', caret: 5, index: 4 });
	expect(up('three')?.index).toBe(2);
	expect(up('two')?.index).toBe(0);
	expect(up('one')).toBeUndefined();
	expect(down('one')?.text).toBe('two');
	expect(down('two')?.text).toBe('three');
	expect(down('three')).toEqual({
		text: 'draft',
		caret: 2,
		index: undefined,
	});
	expect(history.browsing).toBe(false);
	expect(down('draft')).toBeUndefined();
});

test('equal messages for different destinations retain their source indexes', () => {
	const history = new PromptHistory(() => ['same', '', 'same'], {
		deduplicate: false,
	});

	expect(history.recall('up', input(''), 0)?.index).toBe(2);
	expect(history.recall('up', input('same'), 0)?.index).toBe(0);
	expect(history.recall('down', input('same'), 0)?.index).toBe(2);
});

test('editing a recalled prompt starts a new draft, even if the text is then undone', () => {
	const history = new PromptHistory(() => ['one', 'two']);
	expect(history.recall('up', input('original'), 0)?.text).toBe(
		'two',
	);
	history.edited('two!');
	expect(history.recall('down', input('two'), 0)).toBeUndefined();
	expect(history.recall('up', input('two!'), 3)?.text).toBe('two');
	expect(history.recall('down', input('two'), 3)?.text).toBe('two!');
});

test('the first visible row in a scrolled draft is not the history boundary', () => {
	const history = new PromptHistory(() => ['older']);
	expect(
		history.recall(
			'up',
			{ ...input('wrapped'), scrollY: 1, virtualLineCount: 2 },
			4,
		),
	).toBeUndefined();
});
