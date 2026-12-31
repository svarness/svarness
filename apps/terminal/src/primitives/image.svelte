<script lang="ts">
	import { NativeImage } from '@opentui/core';
	import { getRenderer } from 'opentui-svelte';
	import { use_dimensions } from '../dimensions.ts';
	import { ui_preferences } from '../ui/context.ts';
	import {
		has_image_host,
		image_bytes,
		image_host,
		image_url,
	} from './image-host.ts';
	import Text from './text.svelte';
	import type { ImageProps } from './types.ts';

	let { source, alt, area, width, maxHeight, directory }: ImageProps =
		$props();

	const { show_images } = ui_preferences();
	const host = has_image_host() ? image_host() : undefined;
	const renderer = getRenderer();
	const terminal = use_dimensions();
	const remote = $derived(image_url(source));

	const mode = $derived(
		remote ? (host?.remote() ?? 'click') : 'auto',
	);

	const enabled = $derived(show_images(area) && mode !== 'off');
	let requested = $state<string>();

	const ask = $derived(
		remote && mode === 'click' && requested !== remote.href,
	);

	let picture = $state.raw<NativeImage>();

	// The component owns the decoded resource; OpenTUI retains it while painting.
	$effect(() => {
		picture = undefined;

		if (!enabled || ask) return;
		const controller = new AbortController();
		let decoded: NativeImage | undefined;
		const { signal } = controller;
		void image_bytes(source, directory, remote, host, signal)
			.then((bytes) => {
				if (signal.aborted) return;
				decoded = NativeImage.decode(bytes, {
					owner: renderer.nativeScene.resourceContext,
				});
				picture = decoded;
			})
			.catch(() => {
				// Keep the alt text if the source is missing or cannot be decoded.
			});

		return () => {
			controller.abort();
			decoded?.dispose();
		};
	});

	const size = $derived.by(() => {
		if (!picture) return;
		const resolution = renderer.resolution;

		const cell_width = resolution?.width
			? resolution.width / terminal.width
			: 8;

		const cell_height = resolution?.height
			? resolution.height / terminal.height
			: 16;

		const columns = picture.width / cell_width;
		const rows = picture.height / cell_height;

		const scale = Math.min(
			1,
			width / columns,
			(maxHeight ?? terminal.height - 4) / rows,
		);

		return {
			width: Math.max(1, Math.round(columns * scale)),
			height: Math.max(1, Math.round(rows * scale)),
		};
	});
</script>

{#if enabled && ask && remote}
	<Text
		onclick={() => (requested = remote?.href)}
		wrap
		content={`[Load ${alt || 'image'} from ${remote.host}]`}
	/>
{:else if picture && size && enabled}
	<image source={picture} {...size} maxWidth="100%" flexShrink={0} />
{:else if alt}
	<Text wrap content={`[image: ${alt}]`} />
{/if}
