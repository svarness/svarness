import { find_spec } from '@svarness/directives';
import { MarkdownNode, type MarkdownChild } from '@svarness/markdown';

function closing_line(node: MarkdownNode) {
	if (node.kind !== 'paragraph') return false;
	const [line, next] = node.children;

	if (line instanceof MarkdownNode || line?.trim() !== ':::')
		return false;

	return (
		!next ||
		(next instanceof MarkdownNode &&
			(next.kind === 'soft_break' || next.kind === 'hard_break'))
	);
}

function find_close(children: MarkdownChild[], start: number) {
	for (let i = start + 1; i < children.length; i++) {
		const child = children[i];

		if (!(child instanceof MarkdownNode)) continue;

		if (
			child.kind === 'directive_leaf' ||
			child.kind === 'directive_container'
		)
			break;

		if (closing_line(child)) return { index: i, node: child };
	}
}

export function* reply_children(root: MarkdownNode) {
	const children = root.children;

	for (let i = 0; i < children.length; i++) {
		const child = children[i];

		if (
			!(child instanceof MarkdownNode) ||
			child.kind !== 'directive_leaf' ||
			find_spec(child.attrs.name)?.kind !== 'container'
		) {
			yield child;
			continue;
		}

		const match = find_close(children, i);

		if (!match) {
			if (root.closed) yield child;
			continue;
		}

		const { index: end, node: close } = match;
		const box = new MarkdownNode(child.id, 'directive_container');
		box.attrs = child.attrs;
		box.children = children.slice(i + 1, end);
		box.closed = true;
		yield box;
		i = end;

		if (close.children.length > 2) {
			const tail = new MarkdownNode(close.id, 'paragraph');
			tail.children = close.children.slice(2);
			yield tail;
		}
	}
}
