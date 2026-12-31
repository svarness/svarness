import { expect, test } from 'vite-plus/test';
import {
	max_view_depth,
	max_view_items,
	max_view_nodes,
	prepare_view,
	safe_href,
	view_name_problem,
} from './views.ts';

test('view_name_problem validates view titles', () => {
	expect(view_name_problem('')).toMatch(/empty/);
	expect(view_name_problem('a'.repeat(65))).toMatch(/64/);
	expect(view_name_problem('bad/name')).toMatch(/letters/);
	expect(view_name_problem('Package sizes-1.0_ok')).toBeUndefined();
});

test('safe_href allows only http and https URLs', () => {
	expect(safe_href('https://example.com/a')).toBe(
		'https://example.com/a',
	);
	expect(safe_href('http://localhost:3000')).toBe(
		'http://localhost:3000',
	);
	expect(safe_href('javascript:alert(1)')).toBeUndefined();
	expect(safe_href('file:///etc/passwd')).toBeUndefined();
	expect(safe_href(42)).toBeUndefined();
});

test('prepare_view accepts valid block trees and wraps root arrays', () => {
	const result = prepare_view([
		{
			type: 'text',
			bold: true,
			children: [
				'Hello ',
				{ type: 'span', fg: 'green', text: 'world' },
				{ type: 'link', href: 'https://example.com', text: 'docs' },
			],
		},
		{ type: 'progress', value: 3, max: 5, label: 'done' },
	]);

	expect(result.ok).toBe(true);

	if (result.ok) {
		expect(result.cut).toBe(false);
		expect(result.node.type).toBe('box');
	}
});

test('prepare_view rejects unknown types and excessive nesting', () => {
	const unknown = prepare_view({ type: 'script', text: 'nope' });
	expect(unknown.ok).toBe(false);

	let deep: Record<string, unknown> = { type: 'text', text: 'leaf' };

	for (let i = 0; i <= max_view_depth + 1; i++)
		deep = { type: 'box', children: [deep] };
	const nested = prepare_view(deep);
	expect(nested.ok).toBe(false);
});

test('prepare_view cuts lists over max_view_items and trees over max_view_nodes', () => {
	const wide = prepare_view({
		type: 'box',
		children: Array.from({ length: max_view_items + 10 }, (_, i) => ({
			type: 'text',
			text: `row ${i}`,
		})),
	});

	expect(wide.ok).toBe(true);

	if (wide.ok && wide.node.type === 'box') {
		expect(wide.cut).toBe(true);
		expect(wide.node.children).toHaveLength(max_view_items);
	}

	const many = prepare_view({
		type: 'box',
		children: Array.from({ length: 15 }, () => ({
			type: 'box',
			children: Array.from({ length: max_view_items }, (_, i) => ({
				type: 'text',
				text: `x${i}`,
			})),
		})),
	});

	expect(many.ok).toBe(true);

	if (many.ok) {
		expect(many.cut).toBe(true);
		let count = 0;

		const walk = (n: typeof many.node) => {
			count++;

			if (n.type === 'box') n.children?.forEach(walk);
		};

		walk(many.node);
		expect(count).toBeLessThanOrEqual(max_view_nodes);
	}
});
