import {
	inline_role,
	MarkdownNode,
	plain_text,
	type MarkdownChild,
} from '@svarness/markdown';
import { read_directive } from '../directive-data.ts';
import { mention_parts } from '../mentions.ts';
import { status_badge } from '../status-badge.ts';
import type { ThemeColors } from '../theme/palettes.ts';
import {
	file_references,
	fit_widths,
	has_scheme,
	href_of,
	link_target,
	nodes_of,
	type LinkResolver,
	type TextWidth,
} from './text.ts';

export type CellStyle = {
	fg?: string;
	bg?: string;
	bold?: boolean;
	italic?: boolean;
	strike?: boolean;
	href?: string;
};

export type Piece = { text: string; style: CellStyle };

export type CellColors = ThemeColors & {
	code: string;
	link: string;
	badge_style?: string;
	mention?: string;
};

export function inline_directive(
	node: MarkdownNode,
	colors: CellColors,
	resolve: LinkResolver,
): Piece {
	const { name, checked } = read_directive(node);
	const text = plain_text(node);

	if (!checked.ok || !text) return { text, style: {} };

	if (name === 'key')
		return {
			text,
			style: { fg: colors.text, bg: colors.surface, bold: true },
		};

	if (name === 'status')
		return status_badge(
			text,
			checked.args.kind,
			colors,
			colors.badge_style,
		);

	if (name === 'file') {
		const path = String(checked.args.path);
		const href = !has_scheme(path) && resolve(path, 'path');

		if (href) return { text, style: { fg: colors.link, href } };
	}

	return { text, style: {} };
}

export function text_pieces(
	text: string,
	resolve: LinkResolver,
	style: CellStyle = {},
	mention?: string,
): Piece[] {
	if ('href' in style) return [{ text, style }];

	if (mention && text.includes('@'))
		return mention_parts(text).flatMap((part) =>
			part.path
				? [
						{
							text: part.text,
							style: { ...style, fg: mention, bold: true },
						},
					]
				: text_pieces(part.text, resolve, style),
		);

	const pieces: Piece[] = [];
	let start = 0;

	for (const { index, label } of file_references(text)) {
		const href = resolve(label);

		if (!href) continue;

		if (index > start)
			pieces.push({ text: text.slice(start, index), style });
		pieces.push({ text: label, style: { ...style, href } });
		start = index + label.length;
	}

	if (start < text.length)
		pieces.push({ text: text.slice(start), style });

	return pieces;
}

export function cell_pieces(
	children: MarkdownChild[],
	parent: MarkdownNode,
	colors: CellColors,
	resolve: LinkResolver,
	style: CellStyle = {},
	out: Piece[] = [],
): Piece[] {
	for (const child of children) {
		if (!(child instanceof MarkdownNode)) {
			out.push(...text_pieces(child, resolve, style, colors.mention));
			continue;
		}

		const next = (extra: CellStyle) =>
			cell_pieces(
				child.children,
				child,
				colors,
				resolve,
				{ ...style, ...extra },
				out,
			);

		switch (inline_role(child, parent)) {
			case 'strong':
				next({ bold: true });
				break;
			case 'emphasis':
				next({ italic: true });
				break;
			case 'strikethrough':
				next({ strike: true });
				break;
			case 'directive': {
				const piece = inline_directive(child, colors, resolve);
				out.push({
					text: piece.text,
					style: { ...style, ...piece.style },
				});
				break;
			}

			case 'code':
				out.push(
					...text_pieces(plain_text(child), resolve, {
						...style,
						fg: colors.code,
					}),
				);
				break;
			case 'link': {
				const href = resolve(href_of(child)) || undefined;
				next({ fg: colors.link, href });

				const target = link_target(child, resolve);

				if (target)
					out.push({
						text: ` (${target})`,
						style: { ...style, fg: colors.muted, href },
					});
				break;
			}

			case 'image':
				out.push({
					text: `[image: ${plain_text(child)}]`,
					style: { ...style, fg: colors.muted },
				});
				break;
			case 'break':
			case 'soft_break':
				out.push({ text: ' ', style });
				break;
			case 'literal':
				out.push({ text: plain_text(child), style });
				break;
			default:
				if (child.kind === 'footnote_reference')
					out.push({
						text: `[^${String(child.attrs.label)}]`,
						style: { ...style, fg: colors.muted },
					});
				else if (child.kind !== 'html_comment') next({});
		}
	}

	return out;
}

type Char = { ch: string; style: CellStyle };

export function wrap_pieces(
	pieces: Piece[],
	width: number,
	text_width: TextWidth,
): { pieces: Piece[]; used: number }[] {
	const words: Char[][] = [];
	let word: Char[] = [];

	for (const { text, style } of pieces)
		for (const ch of text) {
			if (/\s/.test(ch) && !style.bg) {
				if (word.length) words.push(word);
				word = [];
			} else word.push({ ch, style });
		}

	if (word.length) words.push(word);

	const lines: Char[][] = [];
	let line: Char[] = [];

	const wide = (chars: Char[]) =>
		text_width(chars.map((c) => c.ch).join(''));

	const flush = () => {
		lines.push(line);
		line = [];
	};

	for (let rest of words) {
		while (wide(rest) > width) {
			let lo = 1;
			let hi = rest.length;

			while (lo < hi) {
				const mid = (lo + hi + 1) >> 1;

				if (wide(rest.slice(0, mid)) <= width) lo = mid;
				else hi = mid - 1;
			}

			const take = wide(rest.slice(0, lo)) <= width ? lo : 1;

			if (line.length) flush();
			lines.push(rest.slice(0, take));
			rest = rest.slice(take);
		}

		if (!rest.length) continue;

		if (!line.length) line = rest;
		else if (wide(line) + 1 + wide(rest) <= width) {
			const last = line[line.length - 1].style;
			const style = last === rest[0].style ? last : {};
			line = [...line, { ch: ' ', style }, ...rest];
		} else {
			flush();
			line = rest;
		}
	}

	if (line.length || !lines.length) flush();

	return lines.map((chars) => {
		const out: Piece[] = [];

		for (const { ch, style } of chars) {
			const last = out.at(-1);

			if (last && last.style === style) last.text += ch;
			else out.push({ text: ch, style });
		}

		return { pieces: out, used: wide(chars) };
	});
}

const cells_of = (row: MarkdownNode) => nodes_of(row, 'table_cell');

export type TableLayout = {
	head: MarkdownNode[][];
	body: MarkdownNode[][];
	widths: number[];
	natural: number[];
	used: ReadonlyMap<MarkdownNode, number>;
};

export function table_layout(
	table: MarkdownNode,
	available: number,
	colors: CellColors,
	resolve: LinkResolver,
	text_width: TextWidth,
): TableLayout {
	const head = nodes_of(table, 'table_header').map(cells_of);
	const body = nodes_of(table, 'table_row').map(cells_of);
	const natural: number[] = [];
	const used = new Map<MarkdownNode, number>();

	for (const row of [...head, ...body]) {
		for (const [column, cell] of row.entries()) {
			const pieces = cell_pieces(
				cell.children,
				cell,
				colors,
				resolve,
			);

			const width = text_width(pieces.map((p) => p.text).join(''));
			used.set(cell, width);
			natural[column] = Math.max(natural[column] ?? 1, width);
		}
	}

	return {
		head,
		body,
		widths: fit_widths(natural, available),
		natural,
		used,
	};
}

export function cell_padding(
	used: number,
	width: number,
	align: unknown,
): [string, string] {
	const spare = width - used;
	let before = 0;

	if (align === 'right') before = spare;
	else if (align === 'center') before = Math.floor(spare / 2);

	return [' '.repeat(before + 1), ' '.repeat(spare - before + 1)];
}

export const table_rule = (
	left: string,
	mid: string,
	right: string,
	widths: number[],
) => left + widths.map((w) => '─'.repeat(w + 2)).join(mid) + right;
