import { MarkdownNode, type MarkdownChild } from '@svarness/markdown';
import type { ActivityFold } from '@svarness/presentation';
import { reply_children } from './reply/containers.ts';

// OpenTUI images are layout children, not text spans. Keep adjacent prose
// in the same text run and keep a linked image's destination alongside it.
export function image_runs(items: MarkdownChild[]) {
	const runs: (
		| { text: MarkdownChild[] }
		| { image: MarkdownNode; link?: MarkdownNode }
	)[] = [];

	let start = 0;

	const flush = (end: number) => {
		const text = items.slice(start, end);

		if (
			text.some((c) =>
				c instanceof MarkdownNode
					? c.kind !== 'soft_break' && c.kind !== 'hard_break'
					: c.trim(),
			)
		)
			runs.push({ text });
	};

	for (const [i, child] of items.entries()) {
		if (!(child instanceof MarkdownNode)) continue;

		const link =
			child.kind === 'link' && child.children.length === 1
				? child
				: undefined;

		const image = link ? link.children[0] : child;

		if (
			!(image instanceof MarkdownNode) ||
			image.kind !== 'image' ||
			!image.attrs.src
		)
			continue;
		flush(i);
		runs.push({ image, link });
		start = i + 1;
	}

	if (!start) return [{ text: items }];
	flush(items.length);

	return runs;
}

export type BlockDisplay = ReadonlyMap<number, false | ActivityFold>;

const inline_kinds = new Set([
	'emphasis',
	'strong_emphasis',
	'strikethrough',
	'superscript',
	'subscript',
	'code_span',
	'link',
	'image',
	'hard_break',
	'soft_break',
	'mustache',
	'literal',
	'html',
	'html_comment',
	'svelte_tag',
	'directive_inline',
	'footnote_reference',
	'text',
]);

const skipped_kinds = new Set([
	'line_break',
	'definition',
	'frontmatter',
	'import_statement',
]);

type Group =
	| { key: string; items: MarkdownChild[] }
	| { key: number; node: MarkdownNode; fold?: ActivityFold };

export function markdown_groups(
	node: MarkdownNode,
	display?: BlockDisplay,
) {
	const out: Group[] = [];
	let run: MarkdownChild[] = [];

	const end_run = () => {
		if (run.some((c) => c instanceof MarkdownNode || c.trim()))
			out.push({ key: 'run' + out.length, items: run });
		run = [];
	};

	const children = display ? reply_children(node) : node.children;

	for (const child of children) {
		if (
			!(child instanceof MarkdownNode) ||
			inline_kinds.has(child.kind)
		) {
			run.push(child);
			continue;
		}

		const fold = display?.get(child.id);

		if (fold === false || skipped_kinds.has(child.kind)) continue;
		end_run();
		out.push({ key: child.id, node: child, fold });
	}

	end_run();

	return out;
}
