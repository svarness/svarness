<script lang="ts">
	import type { WidgetRecord } from '@svarness/domain';
	import type { CodeColors } from '@svarness/presentation';
	import { get_primitives } from '../primitives.ts';
	import WidgetBox from './box.svelte';

	let {
		widgets,
		theme,
		onclose,
		background,
		width,
		text_width,
		indent,
	}: {
		widgets: readonly WidgetRecord[];
		theme: CodeColors;
		onclose: (id: number) => void;
		background: string;
		width: number;
		text_width: number;
		indent: number;
	} = $props();

	const { Box, Scroll } = get_primitives();
</script>

<Scroll
	{width}
	marginLeft={indent}
	flexShrink={1}
	scrollbar={{
		thumb: theme.muted,
		track: background,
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
