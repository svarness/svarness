import { expect, test } from 'vite-plus/test';
import { read_page_bytes } from '../index.ts';
import { command_text } from './index.ts';

const lines = (count: number) =>
	Array.from({ length: count }, (_, i) => `line ${i + 1}\n`).join('');

test('output within both limits stays whole', () => {
	for (const text of [
		'',
		'\n',
		'one',
		lines(2000),
		lines(2000).trimEnd(),
	])
		expect(command_text(text)).toEqual({ text });
	const full = 'x'.repeat(read_page_bytes);
	expect(command_text(full)).toEqual({ text: full });
});

test('long output keeps its last 2000 lines or 50 KiB, from a whole line', () => {
	const many = command_text(lines(2500));
	expect(many.cut_to).toBe(2000);
	expect(many.text.startsWith('line 501\n')).toBe(true);
	expect(many.text.endsWith('line 2500\n')).toBe(true);

	const wide = command_text(
		Array.from(
			{ length: 100 },
			(_, i) => `${i}:${'é'.repeat(500)}`,
		).join('\n'),
	);

	expect(wide.cut_to).toBe(50);
	expect(wide.text).toMatch(/^50:é/);
});

test('one line over the limit keeps its end, on a whole character', () => {
	const { text, cut_to } = command_text(`${'🌍'.repeat(20_000)}end`);
	expect(cut_to).toBe(1);
	expect(text).toMatch(/^🌍+end$/u);
	expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(
		read_page_bytes,
	);
});

test('escape codes and carriage returns are left out', () => {
	expect(
		command_text(
			'\u001b[1;31mFAIL\u001b[0m a\r\n\u001b]8;;https://x.y\u0007link\u001b]8;;\u0007\u001b[2K\u001b(B ok',
		),
	).toEqual({ text: 'FAIL a\nlink ok' });
});
