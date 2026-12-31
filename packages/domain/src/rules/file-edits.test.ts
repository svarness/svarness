import { expect, test } from 'vite-plus/test';
import { apply_edits } from './file-edits.ts';

test('exact edits keep adjacent typography, BOM and local line endings', () => {
	const before = '\ufeff“first”  \r\nsecond —\nthird\r\nlast';

	const result = apply_edits(
		before,
		[
			{ old_text: 'first', new_text: '1\na' },
			{ old_text: 'second', new_text: '$&\r\nb' },
			{ old_text: 'third\nlast', new_text: '3\n4' },
		],
		'a',
	);

	expect(result.text).toBe('\ufeff“1\r\na”  \r\n$&\nb —\n3\r\n4');
});

test('mixed fuzzy and exact matches share offsets, preserving untouched lines', () => {
	const before =
		'\ufeffﬁrst  \n“ﬁle”\u00a0—\t\r\ncan’t stop\r\nﬁnal  \n';

	const result = apply_edits(
		before,
		[
			{ old_text: 'stop', new_text: 'start' },
			{ old_text: '"file" -\ncan\'t', new_text: 'A\nB' },
		],
		'a',
	);

	expect(result.text).toBe('\ufeffﬁrst  \nA\r\nB start\r\nﬁnal  \n');
});

test('a fuzzy match keeps adjacent quotes, dashes and whitespace', () => {
	const result = apply_edits(
		'“Keep”   — “ﬁle”\t  \r\n',
		[{ old_text: '"file"', new_text: 'name' }],
		'a',
	);

	expect(result.text).toBe('“Keep”   — name\t  \r\n');
});

test.each([
	['aaa', 'aa'],
	['"x" “x”', '"x"'],
	['x — y\nx – y', 'x - y'],
])('rejects duplicate matches in %s', (before, old_text) => {
	const result = apply_edits(
		before,
		[{ old_text, new_text: 'x' }],
		'a',
	);

	expect(result.error).toContain('matches 2 places');
});

test('rejects overlaps in normalized coordinates', () => {
	const result = apply_edits(
		'ﬁle “x”',
		[
			{ old_text: 'file "x', new_text: 'a' },
			{ old_text: 'x”', new_text: 'b' },
		],
		'a',
	);

	expect(result.error).toContain('overlap');
});
