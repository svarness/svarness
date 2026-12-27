<script lang="ts">
	import {
		notice_parts,
		plain_notice,
		themed_log,
		type CodeColors,
		type NoticeContent,
	} from '@svarness/presentation';
	import { notice_column, set_bar_column } from '../bar-labels.ts';
	import Directive from '../directives/directive.svelte';
	import { get_primitives } from '../primitives.ts';
	import Report from '../report.svelte';
	import StyledText from '../styled-text.svelte';
	import { notice_node } from './node.ts';

	let {
		notice,
		theme,
		margin_top = 0,
	}: {
		notice: NoticeContent;
		theme: CodeColors;
		margin_top?: number;
	} = $props();

	const { Box, Text, Span, Link, link_href, block_room, text_width } =
		get_primitives();

	const room = block_room();
	const lines = $derived(notice_parts(notice));

	const report = $derived(
		plain_notice(notice) || Array.isArray(notice)
			? undefined
			: notice,
	);

	const column = $derived(
		notice_column(lines, room() - 3, text_width),
	);

	set_bar_column(() => column);
</script>

{#snippet body()}
	{#each lines as parts, l (l)}
		{#if
			Array.isArray(parts) &&
			parts.every((part) => part.role === 'failure')
		}
			<StyledText
				body={themed_log(parts, theme)}
				{theme}
				fg={theme.danger}
			/>
		{:else if Array.isArray(parts)}
			<Text fg={theme.text} pre>
				{#each parts as part, i (i)}
					{#if part.href}
						<Link href={link_href(part.href)} fg={theme.accent}>
							{part.text}
						</Link>
					{:else if part.role === 'heading'}
						<Span bold fg={theme.accent}>
							{part.text}
						</Span>
					{:else if part.role === 'failure'}
						<Span fg={theme.danger}>
							{part.text}
						</Span>
					{:else}
						{part.text}
					{/if}
				{/each}
			</Text>
		{:else}
			{const node = $derived(notice_node(parts))}
			{#if node}
				{#key node}<Directive {node} {theme} />{/key}
			{/if}
		{/if}
	{/each}
{/snippet}

{#if report || lines.length}
	<Box marginTop={margin_top} flexShrink={0}>
		{#if plain_notice(notice)}
			{@render body()}
		{:else}
			{#key notice}
				<Report {report} {theme}>
					{@render body()}
				</Report>
			{/key}
		{/if}
	</Box>
{/if}
