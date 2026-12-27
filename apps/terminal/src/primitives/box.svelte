<script lang="ts">
	import type { BoxProps } from '@svarness/ui';
	import { getRenderer } from 'opentui-svelte';
	import { MouseButton } from 'opentui-svelte/core';
	import { on_text_click } from './text-click.ts';

	let {
		children,
		border,
		onclick,
		ontextclick,
		on_height,
		title,
		max_width,
		...rest
	}: BoxProps = $props();

	const edges = $derived.by(() => {
		if (border === true) return true;

		return border ? [...border] : undefined;
	});

	const renderer = getRenderer();

	// A click on a link opens it and does nothing else.
	const text_click = on_text_click(
		() => ontextclick?.(),
		(x, y) => (renderer.getLinkAt(x, y) ? null : ''),
	);

	function measure(this: { height: number }) {
		on_height?.(this.height);
	}
</script>

<box
	{...rest}
	onMouse={ontextclick ? text_click : undefined}
	onSizeChange={on_height ? measure : undefined}
	maxWidth={max_width}
	border={edges}
	borderStyle={edges ? 'rounded' : undefined}
	title={title ? ` ${title} ` : undefined}
	onMouseDown={
		onclick
			? (e) => {
					if (e.button === MouseButton.LEFT) onclick();
				}
			: undefined
	}
>
	{@render children?.()}
</box>
