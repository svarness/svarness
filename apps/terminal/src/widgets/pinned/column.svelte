<script lang="ts">
	import { pin_column_text_width } from '@svarness/app/widgets/pins';
	import type { Widget } from '@svarness/core';
	import type { Theme } from '@svarness/presentation';
	import { Box, Scroll } from '../../primitives/index.ts';
	import WidgetBox from '../../ui/widgets/box.svelte';

	let {
		widgets,
		width,
		theme,
		onclose,
	}: {
		widgets: readonly Widget[];
		width: number;
		theme: Theme;
		onclose: (id: number) => void;
	} = $props();

	const text_width = $derived(pin_column_text_width(width));
</script>

<Scroll
	{width}
	marginLeft={1}
	flexShrink={1}
	scrollbar={{
		thumb: theme.muted,
		track: theme.background,
	}}
>
	{#each widgets as widget (widget.id)}
		<Box marginTop={1} flexShrink={0}>
			<WidgetBox
				{widget}
				{theme}
				width={text_width}
				onclose={() => onclose(widget.id)}
			/>
		</Box>
	{/each}
</Scroll>
