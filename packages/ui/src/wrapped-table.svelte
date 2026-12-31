<script lang="ts">
	import type { MarkdownNode } from '@svarness/markdown';
	import {
		cell_padding,
		cell_pieces,
		table_rule,
		wrap_pieces,
		type CellColors,
		type Piece,
	} from '@svarness/presentation';
	import { get_primitives } from './primitives.ts';

	let {
		head,
		body,
		widths,
		alignments = [],
		wrapped = true,
		border,
		text,
		colors,
	}: {
		head: MarkdownNode[][];
		body: MarkdownNode[][];
		widths: number[];
		alignments?: unknown[];
		wrapped?: boolean;
		border: string;
		text: string;
		colors: CellColors;
	} = $props();

	const { Box, Text, Span, Link, text_width, link_href } =
		get_primitives();

	type CellLine = { pieces: Piece[]; left: string; right: string };

	type Line =
		| { kind: 'rule'; text: string }
		| { kind: 'text'; cells: CellLine[]; bold: boolean };

	const rule = (left: string, mid: string, right: string) =>
		table_rule(left, mid, right, widths);

	function row_lines(cells: MarkdownNode[], bold: boolean): Line[] {
		const split = widths.map((w, c) => {
			const cell = cells[c];

			if (!cell) return [{ pieces: [] as Piece[], used: 0 }];
			const pieces = cell_pieces(
				cell.children,
				cell,
				colors,
				link_href,
			);

			if (!wrapped) {
				const used = pieces.reduce(
					(sum, p) => sum + text_width(p.text),
					0,
				);

				return [{ pieces, used }];
			}

			return wrap_pieces(pieces, w, text_width);
		});

		const height = Math.max(...split.map((w) => w.length));

		return Array.from({ length: height }, (_, i) => ({
			kind: 'text' as const,
			bold,
			cells: split.map((cell_lines, c) => {
				const item = cell_lines[i] ?? { pieces: [], used: 0 };

				const [left, right] = wrapped
					? [' ', ' '.repeat(Math.max(0, widths[c] - item.used) + 1)]
					: cell_padding(item.used, widths[c], alignments[c]);

				return { pieces: item.pieces, left, right };
			}),
		}));
	}

	const lines = $derived.by(() => {
		const out: Line[] = [{ kind: 'rule', text: rule('┌', '┬', '┐') }];

		head.forEach((cells) => {
			out.push(...row_lines(cells, true));
			out.push({ kind: 'rule', text: rule('├', '┼', '┤') });
		});

		body.forEach((cells, r) => {
			out.push(...row_lines(cells, false));

			if (wrapped && r < body.length - 1)
				out.push({ kind: 'rule', text: rule('├', '┼', '┤') });
		});

		out.push({ kind: 'rule', text: rule('└', '┴', '┘') });

		return out;
	});
</script>

<Box flexShrink={0}>
	{#each lines as line, i (i)}
		{#if line.kind === 'rule'}
			<Text fg={border} content={line.text} />
		{:else}
			{const bold = $derived(line.bold)}
			<Text fg={text} pre>
				<Span fg={border}>│</Span>{#each line.cells as cell, c (c)}
					{cell.left}{#each cell.pieces as piece, p (p)}
						<Span
							fg={piece.style.href ? undefined : piece.style.fg}
							bg={piece.style.bg}
							bold={bold || piece.style.bold}
							italic={piece.style.italic}
							strike={piece.style.strike}
						>
							{#if piece.style.href}
								<Link href={piece.style.href} fg={piece.style.fg}>
									{piece.text}
								</Link>
							{:else}
								{piece.text}
							{/if}
						</Span>
					{/each}{cell.right}<Span fg={border}>│</Span>
				{/each}
			</Text>
		{/if}
	{/each}
</Box>
