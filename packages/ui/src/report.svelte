<script lang="ts">
	import type {
		CommandReport,
		ReportSection,
	} from '@svarness/domain';
	import {
		report_columns,
		type ThemeColors,
	} from '@svarness/presentation';
	import type { Snippet } from 'svelte';
	import ActivityRow from './activity-row.svelte';
	import { bordered_frame, get_primitives } from './primitives.ts';
	import ReportRows from './report-rows.svelte';

	let {
		report,
		theme,
		children,
	}: {
		report?: CommandReport;
		theme: ThemeColors;
		children: Snippet;
	} = $props();

	const { Box, Text, Span, text_width } = get_primitives();

	const columns = $derived(report_columns(report, text_width));
</script>

{#snippet section_body(section: ReportSection)}
	{#if section.text}
		<Text fg={theme.muted} wrap content={section.text} />
	{/if}
	{#if section.rows?.length}
		<ReportRows rows={section.rows} {columns} {theme} />
	{/if}
{/snippet}

<Box {...bordered_frame(theme.accent, theme)}>
	{#if report}
		<Text fg={theme.text} wrap>
			<Span bold fg={theme.accent}>
				{report.title}
			</Span>{#if report.summary}
				<Span bold>{'  ' + report.summary}</Span>
			{/if}
		</Text>
	{/if}
	{@render children()}
	{#each report?.sections ?? [] as section, i (i)}
		<Box marginTop={i || section.title ? 1 : 0} flexShrink={0}>
			{#if section.collapsed && section.title}
				<ActivityRow
					item="notice_section"
					{theme}
					summary={section.title}
				>
					{@render section_body(section)}
				</ActivityRow>
			{:else}
				{#if section.title}
					<Text fg={theme.text} bold wrap content={section.title} />
				{/if}
				{@render section_body(section)}
			{/if}
		</Box>
	{/each}
	{#if report?.actions?.length}
		<Box marginTop={1} flexShrink={0}>
			{#each report.actions as action, i (i)}
				<Text wrap fg={theme.muted}>
					<Span fg={theme.accent}>{action.command}</Span>{'  ' +
						action.description}
				</Text>
			{/each}
		</Box>
	{/if}
</Box>
