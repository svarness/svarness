<script module lang="ts">
	import { link_href } from '@svarness/app/transcript/link-href';
	import { fileURLToPath } from 'node:url';
	import type { ImageHost } from '../ui/context.ts';
	import type { ImageProps } from './types.ts';

	function image_url(source: ImageProps['source']) {
		if (typeof source !== 'string') return;

		const url = URL.parse(
			source.startsWith('//') ? 'https:' + source : source,
		);

		if (url?.protocol === 'https:' || url?.protocol === 'http:')
			return url;
	}

	async function image_bytes(
		source: ImageProps['source'],
		directory: string | undefined,
		remote: URL | undefined,
		host: ImageHost | undefined,
		signal: AbortSignal,
	) {
		let bytes: Buffer;

		if (typeof source !== 'string')
			bytes = Buffer.from(source.data, 'base64');
		else if (remote || /^data:image\//i.test(source)) {
			const response = await fetch(remote ?? source, { signal });

			if (!response.ok) throw new Error(response.statusText);
			bytes = Buffer.from(await response.arrayBuffer());
		} else {
			const path = fileURLToPath(
				link_href(source, undefined, directory),
			);

			const image = await host?.read(path, signal);

			if (!image) throw new Error('Image unavailable');
			bytes = Buffer.from(image.data, 'base64');
		}

		signal.throwIfAborted();

		if (
			bytes.subarray(0, 128).toString().trimStart().startsWith('<')
		) {
			const { renderAsync } = await import('@resvg/resvg-js');

			return (await renderAsync(bytes, {}, signal)).asPng();
		}

		return bytes;
	}
</script>

<script lang="ts">
	import { NativeImage } from '@opentui/core';
	import { getRenderer } from 'opentui-svelte';
	import { use_dimensions } from '../dimensions.ts';
	import {
		has_image_host,
		image_host,
		ui_preferences,
	} from '../ui/context.ts';
	import Text from './text.svelte';

	let {
		source,
		alt,
		area,
		width,
		max_height,
		directory,
	}: ImageProps = $props();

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
			(max_height ?? terminal.height - 4) / rows,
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
