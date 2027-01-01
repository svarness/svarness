import {
	code_lines,
	composer_lines,
	composer_list,
	language_of,
	markup_colors,
	token_style,
	type ComposerLine,
	type Theme,
} from '@svarness/presentation';
import {
	SyntaxStyle,
	type NativeResourceOwner,
	type TextareaRenderable,
} from 'opentui-svelte/core';

type Paint = (
	start: number,
	end: number,
	token: string,
	priority?: number,
) => void;

// Keep the delimiters in the coloured ranges: this is source, not a preview.
function markdown(line: ComposerLine, paint: Paint) {
	const { text, inline } = line;
	const list = composer_list.exec(text);

	if (list) paint(list[1].length, list[0].length, 'list');
	else if (/^ {0,3}#{1,6}(?:\s|$)/.test(text))
		paint(0, text.length, 'heading');
	else if (/^ {0,3}>/.test(text)) paint(0, text.length, 'quote');

	const marks =
		/\[[^\]]+\]\([^)]+\)|(?<![\w\\])(\*\*?|__?|~~)(?!\s).+?(?<!\s)\1(?!\w)/gu;

	for (const match of text.matchAll(marks)) {
		const marker = match[1];

		const token = !marker
			? 'link'
			: marker === '_'
				? 'emphasis'
				: marker === '~~'
					? 'strike'
					: 'strong';

		paint(match.index, match.index + match[0].length, token, 1);
	}

	for (const { start, end } of inline) paint(start, end, 'code', 2);
}

export function composer_highlights(
	input: TextareaRenderable,
	owner: NativeResourceOwner,
	theme: Theme,
	source_language?: string,
) {
	const colors = markup_colors(theme);

	const styles = SyntaxStyle.fromStyles(
		{
			heading: { fg: colors.heading, bold: true },
			list: { fg: colors.list },
			quote: { fg: colors.quote },
			link: { fg: colors.link, underline: true },
			code: { fg: colors.code },
			strong: { fg: theme.accent, bold: true },
			emphasis: { fg: theme.accent, italic: true },
			strike: { fg: theme.muted, strikethrough: true },
		},
		owner,
	);

	const buffer = input.editBuffer;
	input.syntaxStyle = styles;

	function update() {
		const draft = input.plainText;
		const lines = composer_lines(draft, source_language);
		buffer.clearAllHighlights();

		function painter(row: number): Paint {
			const line = lines[row];
			// Avoid two document-wide conversions per token on plain ASCII lines.
			const ascii = /^[ -~]*$/.test(line.text);
			const base = ascii ? 0 : buffer.getLineStartOffset(row);

			const column = (index: number) =>
				ascii
					? index
					: buffer.stringIndexToCellOffset(line.start + index) - base;

			return (start, end, token, priority = 0) => {
				if (start === end) return;

				const style_id =
					styles.getStyleId(token) ??
					styles.registerStyle(token, token_style(token, theme));

				buffer.addHighlight(row, {
					start: column(start),
					end: column(end),
					styleId: style_id,
					priority,
				});
			};
		}

		for (let row = 0; row < lines.length; row++) {
			const line = lines[row];

			if (line.kind === 'text') {
				markdown(line, painter(row));
				continue;
			}

			const language = language_of(line.language);

			if (line.kind !== 'code' || !language) {
				painter(row)(0, line.text.length, 'code');
				continue;
			}

			// Tokenize the whole fence so multiline strings and comments continue.
			const start = row;

			while (lines[row + 1]?.kind === 'code') row++;

			const last = lines[row];

			const source = draft.slice(
				line.start,
				last.start + last.text.length,
			);

			code_lines(source, language).forEach((segments, i) => {
				const paint = painter(start + i);
				let at = 0;

				for (const { text, token } of segments) {
					if (token) paint(at, at + text.length, token);
					at += text.length;
				}
			});
		}
	}

	update();
	buffer.on('content-changed', update);

	return () => {
		buffer.off('content-changed', update);

		if (!buffer.isDestroyed) input.syntaxStyle = null;
		styles.destroy();
	};
}
