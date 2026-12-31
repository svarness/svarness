<script lang="ts">
	import { pin_column_text_width } from '@svarness/app/widgets/pins';
	import type { Widget } from '@svarness/core';
	import type { Theme } from '@svarness/presentation';
	import PinnedColumn from '../../ui/widgets/pinned-column.svelte';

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
</script>

<PinnedColumn
	{widgets}
	{theme}
	{onclose}
	background={theme.background}
	{width}
	text_width={pin_column_text_width(width)}
	indent={1}
/>
