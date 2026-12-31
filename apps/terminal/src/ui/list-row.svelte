<script lang="ts">
	import type { ThemeColors } from '@svarness/presentation';
	import type { Snippet } from 'svelte';
	import { Box, Text } from '../primitives/index.ts';

	let {
		active,
		theme,
		content,
		onclick,
		children,
	}: {
		active: boolean;
		/** A panel's theme, whose background stands out from the panel. */
		theme: ThemeColors;
		content?: string;
		onclick?: () => void;
		children?: Snippet;
	} = $props();
</script>

<Box
	paddingLeft={2}
	flexShrink={0}
	backgroundColor={active ? theme.background : undefined}
	{onclick}
>
	<Text
		pre
		selectable={false}
		fg={active ? theme.accent : theme.text}
		{content}
		{children}
	/>
</Box>
