import { max_view_items, type JsonValue } from '@svarness/domain';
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

async function mount(data: JsonValue, width: number, height: number) {
	const shown = new ShownData(data);

	const ui = await testRender(Host, {
		width,
		height,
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

const note = (frame: string) => frame.includes('View cut');

test('the cut note renders only while the view exceeds the item cap', async () => {
	const view = await mount(flat_tree(10), 100, 260);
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

test('a cut view shows its notice at narrow widths', async () => {
	const view = await mount(flat_tree(250), 36, 260);
	const out = view.frame();
	await view.dispose();
	expect(out).toContain(view_cut_text.slice(0, 30));
});
