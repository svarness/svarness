import {
	art_cell,
	splash_size,
	SplashScene,
	themes,
	typed_facts,
} from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { expect, onTestFinished, test } from 'vite-plus/test';
import PixelsHost from './test/pixels-host.svelte';
import Splash from './ui/splash.svelte';

const theme = themes[0];

const brightness = (pixels: Uint8Array) =>
	pixels.reduce((total, value) => total + value, 0) / pixels.length;

const scene = (animate: boolean) => {
	const size = splash_size(100, { width: 5, height: 11 });

	if (!size) throw new Error('100 columns should fit the sign');

	return new SplashScene(size, theme, { animate });
};

test('the sign is a square of whole cells, and needs room for its tile', () => {
	const cell = { width: 5, height: 11 };
	const size = splash_size(100, cell);

	expect(size?.rows).toBe(13);
	expect(size && Math.abs(size.width - size.height)).toBeLessThan(11);
	expect(splash_size(10, cell)?.columns).toBe(10);
	expect(splash_size(3, cell)).toBeUndefined();
});

test('art pixels are a whole number of screen pixels when the cell allows', () => {
	expect(art_cell({ width: 10, height: 22 })).toEqual({
		width: 5,
		height: 11,
	});
	expect(art_cell({ width: 9, height: 18 })).toEqual({
		width: 3,
		height: 6,
	});
});

test('the still sign is lit at once and never ticks', () => {
	const still = scene(false);

	expect(still.done).toBe(true);
	expect(brightness(still.render())).toBeGreaterThan(20);
});

test('the sign starts dark and ends as the still sign', () => {
	const animated = scene(true);
	const dark = brightness(animated.render());

	while (!animated.done) animated.step(1 / 24);
	const lit = animated.render();

	expect(dark).toBeLessThan(brightness(lit));
	expect(lit).toEqual(scene(false).render());
});

test('a lit sign is not redrawn: the frame count stays put', () => {
	const still = scene(false);

	still.render();
	const { frame } = still;

	still.step(1);
	still.render();
	expect(still.frame).toBe(frame);
});

const frame_band = (lit: SplashScene, pixels: Uint8Array) => {
	const { width, height, tile } = lit.size;
	const rows = Math.floor((height - tile) / 2 + tile * 0.1);

	return pixels.slice(0, rows * width * 4);
};

test('the pointer pushes the characters aside, the frame stays, and the sign comes back as it was', () => {
	const lit = scene(false);
	const still = lit.render().slice();
	const { width, height } = lit.size;

	lit.stir(width * 0.47, height * 0.5);
	expect(lit.done).toBe(false);
	lit.step(1 / 24);
	lit.step(1 / 24);
	const pushed = lit.render().slice();

	expect(pushed).not.toEqual(still);
	expect(frame_band(lit, pushed)).toEqual(frame_band(lit, still));

	for (let steps = 0; !lit.done; steps++) {
		if (steps > 240) throw new Error('the sign never came to rest');
		lit.step(1 / 24);
	}

	expect(lit.render()).toEqual(still);
});

test('a pointer in the corner, away from the characters, moves nothing', () => {
	const lit = scene(false);

	lit.render();
	const { frame } = lit;

	lit.stir(0, 0);
	expect(lit.done).toBe(true);
	lit.step(1 / 24);
	lit.render();
	expect(lit.frame).toBe(frame);
});

test('the mouse over the picture stirs its source at that pixel, unless it is not animated', async () => {
	const stirs: [number, number][] = [];

	const source = () => ({
		size: { columns: 10, rows: 5, width: 20, height: 20 },
		render: () => new Uint8Array(20 * 20 * 4),
		frame: 0,
		step() {},
		done: true,
		stir: (x: number, y: number) => void stirs.push([x, y]),
	});

	for (const animate of [true, false]) {
		const ui = await testRender(PixelsHost, {
			width: 40,
			height: 10,
			props: { animate, source },
		});

		onTestFinished(async () => ui.dispose());
		await ui.renderOnce();
		await ui.mockMouse.moveTo(3, 2);
		await ui.renderOnce();
	}

	expect(stirs).toEqual([[7, 10]]);
});

test('without images the splash draws the sign as blocks, with the facts under it', async () => {
	const ui = await testRender(Splash, {
		width: 100,
		height: 24,
		props: {
			theme,
			width: 96,
			animate: false,
			facts: [{ label: 'version', value: 'svarness 1.2.3' }],
		},
	});

	await ui.renderOnce();
	const frame = ui.captureCharFrame();

	expect(frame).toMatch(/[▀▄█▌▐▖▗▘▝▚▞▙▛▜▟]/);
	expect(frame).toContain('version  svarness 1.2.3');
});

test('the facts type out a line at a time, labels in one column', () => {
	const facts = [
		{ label: 'version', value: 'svarness 1.2.3' },
		{ label: 'runtime', value: 'Node 26' },
	];

	expect(typed_facts(facts, 0)).toEqual([
		{ label: '', value: '' },
		{ label: '', value: '' },
	]);
	expect(typed_facts(facts, 0.1)).toEqual([
		{ label: 'version  ', value: 'sv' },
		{ label: '', value: '' },
	]);
	expect(typed_facts(facts, Infinity)[1]).toEqual({
		label: 'runtime  ',
		value: 'Node 26',
	});
});
