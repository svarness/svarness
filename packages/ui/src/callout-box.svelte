<script lang="ts">
	import type { Snippet } from 'svelte';
	import {
		block_theme,
		bordered_frame,
		get_primitives,
	} from './primitives.ts';
	import { text_of } from './views.ts';

	let {
		kind,
		text,
		title,
		children,
	}: {
		kind?: string;
		text?: string;
		title?: string;
		children?: Snippet;
	} = $props();

	const { Box, Text } = get_primitives();
	const current = block_theme();
	const theme = $derived(current());
	const content = $derived(text_of(text));

	const { color, label } = $derived.by(() => {
		if (kind === 'tip') return { color: theme.success, label: 'Tip' };

		if (kind === 'warning')
			return { color: theme.warning, label: 'Warning' };

		if (kind === 'danger')
			return { color: theme.danger, label: 'Danger' };

		return { color: theme.accent, label: 'Info' };
	});
</script>

<Box {...bordered_frame(color, theme)}>
	<Text fg={color} bold content={text_of(title) || label} />
	{#if children}
		{@render children()}
	{:else if content}
		<Text fg={theme.text} {content} />
	{/if}
</Box>
