<script lang="ts">
	import {
		create_styled_text,
		type ThemedText,
	} from '@svarness/presentation';
	import type { Snippet } from 'svelte';
	import { get_primitives } from './primitives.ts';

	let props: ThemedText & {
		pre?: boolean;
		/** Inside a row that has its own line: keep the label or not. */
		frame?: 'label' | 'none';
		onclick?: () => void;
		children?: Snippet;
	} = $props();

	const { Box, Text, Span, text_width } = get_primitives();
	const render = create_styled_text(text_width);
	const shown = $derived(render(props));
</script>

{#snippet content()}
	<Text
		pre={props.pre ?? true}
		wrap={props.wrap}
		fg={shown.fg}
		onclick={props.onclick}
	>
		{#each shown.spans as span, i (i)}
			<Span {...span.style}>
				{span.text}
			</Span>
		{/each}{@render props.children?.()}
	</Text>
{/snippet}

{#if shown.label && props.frame !== 'none'}
	<Text fg={props.theme.muted} content={shown.label} />
{/if}
{#if shown.label !== undefined && !props.frame}
	<Box
		border={['left']}
		borderColor={props.theme.border}
		paddingLeft={1}
		flexShrink={0}
	>
		{@render content()}
	</Box>
{:else}
	{@render content()}
{/if}
