<script lang="ts">
	import type { AppServices } from '@svarness/app/services';
	import { clip_label } from '@svarness/app/status';
	import { current_trace } from '@svarness/app/trace-list.svelte';
	import { pin_column_text_width } from '@svarness/app/widgets/pins';
	import {
		trace_extent,
		trace_title_text,
		trace_unavailable_text,
		type Theme,
	} from '@svarness/presentation';
	import { use_dimensions } from '../dimensions.ts';
	import { Box, Text } from '../primitives/index.ts';
	import Waterfall from './waterfall.svelte';

	let {
		services,
		theme,
		column,
		onopen,
		onclose,
	}: {
		services?: AppServices;
		theme: Theme;
		column: number;
		onopen: () => void;
		onclose: () => void;
	} = $props();

	const dimensions = use_dimensions();
	const trace = $derived(current_trace(services));
	const prompt = $derived(trace?.prompts.at(-1));
	const run = $derived(prompt?.runs.at(-1));

	const beside = $derived(column > 0);

	const width = $derived(
		beside ? pin_column_text_width(column) : dimensions.width - 4,
	);

	const rows = $derived(
		beside
			? Math.max(1, Math.min(8, Math.floor(dimensions.height / 4)))
			: 1,
	);

	const title = $derived(
		`${trace_title_text}: ${trace?.failures ?? 0} failed`,
	);
</script>

<Box
	flexShrink={0}
	paddingX={beside ? 1 : 0}
	marginLeft={beside ? 1 : 0}
	border={beside}
	borderColor={beside ? theme.border : undefined}
>
	<Box flexDirection="row" gap={1}>
		<Box flexGrow={1}>
			<Text
				bold
				fg={theme.accent}
				content={clip_label(title, width - 10)}
				onclick={onopen}
			/>
		</Box>
		<Text fg={theme.muted} content="Ctrl+X ×" onclick={onclose} />
	</Box>
	{#if run}
		{const extent = $derived(trace_extent([run]))}
		{#each run.spans.slice(-rows) as span (span.id)}
			<Waterfall
				{span}
				{theme}
				{width}
				from={extent.from}
				to={extent.to}
				last={span === run.spans.at(-1)}
				onclick={onopen}
			/>
		{/each}
	{:else}
		<Text
			fg={theme.muted}
			content={clip_label(
				trace ? 'Waiting for activity…' : trace_unavailable_text,
				width,
			)}
		/>
	{/if}
</Box>
