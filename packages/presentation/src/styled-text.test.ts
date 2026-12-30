import { expect, test } from 'vite-plus/test';
import { create_styled_text } from './styled-text.ts';
import { themes } from './theme/palettes.ts';

const render = () => create_styled_text((s) => s.length);

const block = {
	info: 'ts',
	code: 'const b = ',
	theme: themes[0],
	streaming: true,
};

test('typing in an open fence keeps unchanged spans local to that fence', () => {
	const show = render();
	const first = show(block);
	const next = show({ ...block, code: block.code + '2;' });

	expect(first.spans[0].text).toBe('const');
	expect(next.spans[0]).toBe(first.spans[0]);
	expect(next.spans.map((span) => span.text).join('')).toBe(
		block.code + '2;',
	);
	expect(render()(block).spans[0]).not.toBe(first.spans[0]);
});

test('an edited, restyled or closed fence matches a fresh render', () => {
	const show = render();

	const theme = {
		...block.theme,
		syntax: { ...block.theme.syntax, keyword: '#ff0077' },
		styles: { keyword: { bold: true, italic: true } },
	};

	show(block);

	for (const update of [
		{ ...block, theme },
		{ ...block, theme: { ...theme, styles: {} } },
		{ ...block, code: 'const a = `multiline\nconst b = ' },
		{ ...block, code: 'let a' },
		{ ...block, info: 'plain' },
		{ ...block, streaming: false },
	])
		expect(show(update)).toEqual(render()(update));
});
