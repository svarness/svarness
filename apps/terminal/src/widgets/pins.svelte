<script lang="ts">
	import type { AppServices } from '@svarness/app/services';
	import { pin_column_width } from '@svarness/app/widgets/pins';
	import type { Widget } from '@svarness/core';
	import type { Theme } from '@svarness/presentation';
	import { get_primitives } from '@svarness/ui';
	import type { Snippet } from 'svelte';
	import {
		reserve_pin_space,
		use_dimensions,
	} from '../dimensions.ts';
	import PinnedTrace from '../trace/pinned.svelte';
	import PinnedColumn from './pinned/column.svelte';
	import PinnedStrip from './pinned/strip.svelte';

	let {
		children,
		side,
		panel_width,
		widgets,
		preferred,
		theme,
		services,
		trace = $bindable(false),
		onopen,
		onclose,
	}: {
		children: Snippet;
		side?: Snippet;
		panel_width?: number;
		widgets: readonly Widget[];
		preferred: number;
		theme: Theme;
		services?: AppServices;
		trace?: boolean;
		onopen: () => void;
		onclose: (id: number) => void;
	} = $props();

	const { Box } = get_primitives();
	const dimensions = use_dimensions();

	const column = $derived(
		pin_column_width(dimensions.width, preferred),
	);

	const dock = $derived.by(() => {
		if (!column || !side) return 0;

		return panel_width ?? column + 1;
	});

	const pinned = $derived(
		column && (trace || widgets.length) ? column + 1 : 0,
	);

	const reserved = $derived(Math.max(dock, pinned));

	reserve_pin_space(() => reserved);
</script>

{#snippet pins()}
	{#if trace}
		<PinnedTrace
			{services}
			{theme}
			{column}
			{onopen}
			onclose={() => (trace = false)}
		/>
	{/if}
	{#if widgets.length}
		{#if column}
			<Box flexGrow={1}>
				<PinnedColumn {widgets} width={column} {theme} {onclose} />
			</Box>
		{:else}
			<PinnedStrip {widgets} {theme} {onclose} />
		{/if}
	{/if}
{/snippet}

<Box
	flexDirection={side && !column ? 'column' : 'row'}
	flexGrow={1}
	height={1}
>
	{@render children()}
	{#if reserved || side}
		<Box
			width={reserved || '100%'}
			height={column ? '100%' : '50%'}
			flexShrink={0}
		>
			{#if side}
				<Box flexGrow={1} flexBasis={0} marginLeft={reserved - dock}>
					{@render side()}
				</Box>
			{/if}
			{#if pinned}
				<Box
					flexGrow={widgets.length ? 1 : 0}
					flexBasis={widgets.length ? 0 : 'auto'}
					marginLeft={reserved - pinned}
				>
					{@render pins()}
				</Box>
			{/if}
		</Box>
	{/if}
</Box>
{#if !column}{@render pins()}{/if}
