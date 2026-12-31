<script lang="ts">
	import type { Bar, chart_bars } from '@svarness/directives';
	import { bar, sparkline } from '@svarness/presentation';
	import {
		Box,
		Span,
		Text,
		text_width,
	} from '../primitives/index.ts';
	import { bar_cells, bar_label } from './bar-labels.ts';
	import { block_theme } from './context.ts';
	import { text_of, view_rows } from './views.ts';

	let {
		rows,
		parsed,
		title,
		type,
	}: {
		rows?: Bar[];
		parsed?: ReturnType<typeof chart_bars>;
		title?: string;
		type?: 'bar' | 'sparkline';
	} = $props();

	const current = block_theme();
	const theme = $derived(current());
	const heading = $derived(text_of(title));
	const bars = $derived(parsed?.bars ?? view_rows(rows));

	const note = $derived.by(() => {
		if (!parsed) return;
		const { skipped } = parsed;

		if (skipped)
			return `${skipped} ${skipped === 1 ? 'row' : 'rows'} skipped (not a number)`;

		return bars.length ? undefined : 'No data yet';
	});

	const label = bar_label();
	const values = $derived(bars.map((b) => b.value));
	const high = $derived(Math.max(0, ...values));

	const width = $derived(
		Math.min(
			parsed ? Infinity : 40,
			Math.max(0, ...bars.map((b) => text_width(b.label))),
		),
	);
</script>

<Box flexShrink={0}>
	{#if heading}<Text fg={theme.text} bold content={heading} />{/if}
	{#if type === 'sparkline'}
		<Text fg={theme.accent} pre>
			{sparkline(values)}<Span fg={theme.muted}>
				{values.length
					? ` ${Math.min(...values)}–${Math.max(...values)}`
					: ''}
			</Span>
		</Text>
	{:else if bars.length || note}
		<Text fg={theme.text} pre>
			{#each bars as b, i (i)}
				<Span fg={theme.muted}>
					{label(b.label, width + 1)}
				</Span><Span fg={theme.accent}>
					{bar(high > 0 ? b.value / high : 0, bar_cells)}
				</Span>{' ' + b.value}{i + 1 < bars.length ? '\n' : ''}
			{/each}
		</Text>
	{:else}
		<Text fg={theme.muted} content="No data" />
	{/if}
	{#if note}<Text fg={theme.muted} content={note} />{/if}
</Box>
