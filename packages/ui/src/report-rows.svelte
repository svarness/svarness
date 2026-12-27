<script lang="ts">
	import type { ReportRow } from '@svarness/domain';
	import {
		bar,
		is_stat,
		report_value,
		type report_columns,
		type ThemeColors,
	} from '@svarness/presentation';
	import { get_primitives } from './primitives.ts';

	let {
		rows,
		columns,
		theme,
	}: {
		rows: readonly ReportRow[];
		columns: ReturnType<typeof report_columns>;
		theme: ThemeColors;
	} = $props();

	const { Box, Text, Span, text_width, block_room } =
		get_primitives();

	const room = block_room();
	const fits = $derived(columns.label + columns.digits + 5 <= room());
</script>

{#each rows as row, i (i)}
	{const color = $derived(row.tone ? theme[row.tone] : theme.text)}
	{#if fits && is_stat(row)}
		<Text pre fg={theme.muted}>
			{row.label}{' '.repeat(
				columns.label - text_width(row.label) + 2,
			)}<Span bold fg={color}>
				{report_value(row.value).padStart(columns.digits)}
			</Span>
		</Text>
	{:else}
		<Text wrap fg={theme.muted}>
			{#if row.share !== undefined}
				<Span fg={theme.accent}>
					{bar(row.share, 12) + ' '}
				</Span>
			{/if}<Span
				bold
				fg={row.value === undefined ? color : theme.text}
			>
				{row.label}
			</Span>{#if row.value !== undefined}
				<Span fg={row.tone ? color : theme.muted} bold={!!row.tone}>
					{': ' + report_value(row.value)}
				</Span>
			{/if}
		</Text>
	{/if}
	{#if row.detail}
		<Box paddingLeft={2} flexShrink={0}>
			<Text fg={theme.muted} wrap content={row.detail} />
		</Box>
	{/if}
{/each}
