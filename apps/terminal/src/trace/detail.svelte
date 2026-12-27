<script lang="ts">
	import type { AppServices } from '@svarness/app/services';
	import type { TraceSpan } from '@svarness/domain';
	import {
		ansi_log,
		clock_text,
		money,
		output_language,
		shortcuts,
		span_not_found_text,
		span_output_cut_text,
		span_time_text,
		span_unfinished_text,
		stats_text,
		tokens_text,
		type Theme,
	} from '@svarness/presentation';
	import { get_primitives } from '@svarness/ui';
	import StyledText from '@svarness/ui/styled-text.svelte';
	import SidePanel from '../primitives/side-panel.svelte';
	import SourceText from '../primitives/source-text.svelte';

	let {
		theme,
		services,
		id,
		span,
		onclose,
	}: {
		theme: Theme;
		services?: AppServices;
		id: number;
		span?: TraceSpan;
		onclose: () => void;
	} = $props();

	const { Text } = get_primitives();

	const ended = $derived(span?.ended_at);

	const detail = $derived.by(() => {
		void ended;

		try {
			return services?.trace_span?.(id);
		} catch {
			return undefined;
		}
	});
</script>

<SidePanel
	{theme}
	{onclose}
	title="Trace details"
	footer={shortcuts(
		['↑↓', 'scroll'],
		['PgUp/PgDn', ''],
		['Esc', 'back'],
	)}
>
	{#if detail}
		<Text fg={theme.accent} bold wrap content={detail.name} />
		<Text
			pre
			fg={theme.muted}
			wrap
			content={`Prompt ${detail.turn_ordinal + 1} • ${clock_text(detail.started_at)}  ${span_time_text(detail.duration_ms)}`}
		/>
		{#if detail.ended_at === null}
			<Text fg={theme.warning} wrap content={span_unfinished_text} />
		{/if}
		{#if detail.exit_code !== null}
			<Text
				fg={theme.text}
				content={`Exit code ${detail.exit_code}`}
			/>
		{/if}
		{#if detail.kind === 'request'}
			<Text
				pre
				fg={theme.text}
				wrap
				content={stats_text(
					[
						detail.provider ?? undefined,
						detail.stop_reason ?? undefined,
					],
					[
						tokens_text(
							detail.input_tokens ?? 0,
							detail.output_tokens ?? 0,
						),
					],
					[detail.cost_usd ? money(detail.cost_usd) : undefined],
				)}
			/>
		{/if}
		{#if detail.error_text}
			<StyledText
				body={ansi_log(detail.error_text, theme)}
				{theme}
				fg={theme.danger}
				wrap
			/>
		{/if}
		{#if detail.arguments}
			<Text
				fg={theme.accent}
				content={detail.kind === 'check' ? 'Command' : 'Arguments'}
			/>
			<SourceText
				text={detail.arguments}
				language={detail.kind === 'check' ? undefined : 'json'}
				{theme}
			/>
		{/if}
		{#if
			detail.output !== null && detail.output !== detail.error_text
		}
			<Text fg={theme.accent} content="Output" />
			{const language = $derived(
				output_language(detail.name, detail.arguments),
			)}
			{#if language}
				<SourceText text={detail.output} {language} {theme} />
			{:else}
				<StyledText
					body={ansi_log(detail.output, theme)}
					{theme}
					wrap
				/>
			{/if}
		{/if}
		{#if detail.truncated}
			<Text fg={theme.warning} wrap content={span_output_cut_text} />
		{/if}
	{:else}
		<Text fg={theme.warning} wrap content={span_not_found_text} />
	{/if}
</SidePanel>
