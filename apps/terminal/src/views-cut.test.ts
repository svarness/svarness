import {
	max_view_items,
	max_view_nodes,
	type JsonValue,
} from '@svarness/domain';
import { themes, view_cut_text } from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { expect, test } from 'vite-plus/test';
import Host from './test/view/host.svelte';
import { ShownData } from './test/view/store.svelte.ts';

const flat_tree = (n: number): JsonValue => ({
	type: 'box',
	children: Array.from({ length: n }, (_, i) => ({
		type: 'text',
		text: `n${i}`,
	})),
});

const grouped_tree = (outer: number, inner: number): JsonValue => ({
	type: 'box',
	children: Array.from({ length: outer }, (_, g) => ({
		type: 'box',
		children: Array.from({ length: inner }, (_, i) => ({
			type: 'text',
			text: `g${g}-row-${i}`,
		})),
	})),
});

async function mount(data: JsonValue, width: number) {
	const shown = new ShownData(data);

	const ui = await testRender(Host, {
		width,
		height: 3000,
		props: { shown, theme: themes[0] },
	});

	await ui.renderOnce();

	return {
		frame: () => ui.captureCharFrame(),
		show: async (next: JsonValue) => {
			shown.data = next;
			await ui.renderOnce();
		},
		dispose: () => ui.dispose(),
	};
}

const drawn = (frame: string) =>
	frame.match(/\bn\d+\b/g)?.length ?? 0;

const group_rows = (frame: string) =>
	frame.match(/\bg\d+-row-\d+\b/g)?.length ?? 0;

const note = (frame: string) => frame.includes('View cut');

test('one list of 150 shows all of it, with no note', async () => {
	const view = await mount(flat_tree(150), 100);
	const out = view.frame();
	await view.dispose();
	expect(drawn(out)).toBe(150);
	expect(note(out)).toBe(false);
});

test('a list over max_view_items is cut with the note', async () => {
	const view = await mount(flat_tree(250), 100);
	const out = view.frame();
	await view.dispose();
	expect(drawn(out)).toBe(max_view_items);
	expect(note(out)).toBe(true);
});

test('nested lists exceeding max_view_nodes never exceed the total cap', async () => {
	const view = await mount(grouped_tree(30, 100), 100);
	const out = view.frame();
	await view.dispose();
	expect(group_rows(out)).toBeLessThanOrEqual(max_view_nodes);
	expect(group_rows(out)).toBeGreaterThan(1800);
	expect(note(out)).toBe(true);
});

for (const width of [36, 100]) {
	test(`a view that fits draws every row and no note at ${width} columns`, async () => {
		const view = await mount(grouped_tree(2, 20), width);
		const out = view.frame();
		await view.dispose();
		expect(out).toContain('g0-row-0');
		expect(out).toContain('g1-row-19');
		expect(note(out)).toBe(false);
	});

	test(`a cut view says so at ${width} columns`, async () => {
		const view = await mount(grouped_tree(30, 100), width);
		const out = view.frame();
		await view.dispose();
		expect(out).toContain(view_cut_text.slice(0, width - 6));
	});
}

test('the note shows only while the data is cut', async () => {
	const view = await mount(flat_tree(10), 100);
	expect(drawn(view.frame())).toBe(10);
	expect(note(view.frame())).toBe(false);
	await view.show(flat_tree(250));
	expect(drawn(view.frame())).toBe(max_view_items);
	expect(note(view.frame())).toBe(true);
	await view.show(flat_tree(10));
	expect(drawn(view.frame())).toBe(10);
	expect(note(view.frame())).toBe(false);
	await view.dispose();
});
