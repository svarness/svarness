<script lang="ts">
	import {
		NativeImage,
		type MouseEvent,
		type OptimizedBuffer,
	} from '@opentui/core';
	import {
		art_cell,
		halve_rows,
		type CellSize,
	} from '@svarness/presentation';
	import { getRenderer, onAnimationTick } from 'opentui-svelte';
	import { onDestroy } from 'svelte';
	import type { PixelSource, PixelsProps } from './types.ts';

	let { source, animate, more, ontick }: PixelsProps = $props();

	const renderer = getRenderer();

	const screen_cell = (): CellSize | undefined => {
		const resolution = renderer.resolution;
		const { terminalWidth: cols, terminalHeight: rows } = renderer;

		if (!resolution || !cols || !rows) return undefined;

		return {
			width: Math.round(resolution.width / cols),
			height: Math.round(resolution.height / rows),
		};
	};

	let image_cell = $state(screen_cell());

	const frames = $derived(
		source(
			image_cell ? art_cell(image_cell) : { width: 2, height: 4 },
		),
	);

	const size = $derived(frames?.size);

	let stirred = $state(false);

	const moving = $derived(
		animate && (stirred || !frames?.done || more),
	);

	let finished: PixelSource | undefined;

	onAnimationTick(
		() => (moving ? 24 : undefined),
		(delta) => {
			const seconds = delta / 1000;

			if (frames?.done) finished = frames;
			else frames?.step(seconds);

			if (!frames || finished === frames) ontick?.(seconds);

			if (frames?.done) stirred = false;
			renderer.requestRender();
		},
	);

	function stir(this: { x: number; y: number }, event: MouseEvent) {
		if (!animate || !frames?.stir) return;
		const { width, height, columns, rows } = frames.size;

		frames.stir(
			((event.x - this.x + 0.5) * width) / columns,
			((event.y - this.y + 0.5) * height) / rows,
		);
		stirred = !frames.done;
	}

	let shown:
		| { image: NativeImage; source: PixelSource; frame: number }
		| undefined;

	onDestroy(() => shown?.image.dispose());

	function image_of(
		current: PixelSource,
		pixels: Uint8Array,
		to: CellSize,
	) {
		if (shown?.source === current && shown.frame === current.frame)
			return shown.image;

		const small = NativeImage.fromRgba(
			pixels,
			current.size.width,
			current.size.height,
		);

		const image = small.resize({
			width: current.size.columns * to.width,
			height: current.size.rows * to.height,
			kernel: 'nearest',
		});

		small.dispose();
		shown?.image.dispose();
		shown = { image, source: current, frame: current.frame };

		return image;
	}

	function draw(
		this: { x: number; y: number },
		buffer: OptimizedBuffer,
	) {
		const measured = screen_cell();

		if (
			measured?.width !== image_cell?.width ||
			measured?.height !== image_cell?.height
		)
			image_cell = measured;

		if (!frames) return;
		const pixels = frames.render();
		const image = image_cell && image_of(frames, pixels, image_cell);

		if (image) {
			buffer.drawImage(
				image,
				this.x,
				this.y,
				frames.size.columns,
				frames.size.rows,
				image.width,
				image.height,
			);

			return;
		}

		const blocks = halve_rows(
			pixels,
			frames.size.width,
			frames.size.height,
		);

		buffer.drawSuperSampleBuffer(
			this.x,
			this.y,
			blocks,
			blocks.length,
			'rgba8unorm',
			frames.size.width * 4,
		);
	}
</script>

{#if size}
	<box
		width={size.columns}
		height={size.rows}
		renderAfter={draw}
		onMouseMove={stir}
	></box>
{/if}
