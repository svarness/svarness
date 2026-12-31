<script lang="ts">
	import {
		first_line,
		pin_strip_rows,
	} from '@svarness/app/widgets/pins';
	import { widget_args_text, type Widget } from '@svarness/core';
	import {
		widget_status_prefix,
		widget_tone,
		type Theme,
	} from '@svarness/presentation';
	import { Box, Span, Text } from '../../primitives/index.ts';

	let {
		widgets,
		theme,
		onclose,
	}: {
		widgets: readonly Widget[];
		theme: Theme;
		onclose: (id: number) => void;
	} = $props();

	const shown = $derived(widgets.slice(-pin_strip_rows));
	const hidden = $derived(widgets.length - shown.length);
</script>

<Box flexShrink={0}>
	{#if hidden > 0}
		<Text fg={theme.muted} content={`+${hidden} more pinned`} />
	{/if}
	{#each shown as widget (widget.id)}
		{const args = $derived(widget_args_text(widget.args, true))}
		{const value = $derived(first_line(widget.value.text))}
		{const tone = $derived(
			widget_tone(widget.live, widget.value.status),
		)}
		<Box flexDirection="row" height={1} flexShrink={0}>
			<text
				fg={theme.muted}
				flexGrow={1}
				flexShrink={1}
				whiteSpace="pre"
				wrapMode="none"
			>
				<Span fg={theme[tone]}>●</Span>
				{widget_status_prefix(widget.live)}<Span bold fg={theme.text}>
					{widget.source}
				</Span>{args ? ' ' + args : ''}{value ? ': ' + value : ''}
			</text>
			<Box marginLeft={1} flexShrink={0}>
				<Text
					fg={theme.muted}
					content="×"
					onclick={() => onclose(widget.id)}
				/>
			</Box>
		</Box>
	{/each}
</Box>
