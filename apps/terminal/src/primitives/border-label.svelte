<script lang="ts">
	import { parseColor, StyledText } from 'opentui-svelte/core';

	let {
		position,
		content,
		fg,
		bg,
	}: {
		position: 'top-right' | 'bottom-left' | { left: number };
		content: string | { text: string; fg: string }[];
		fg?: string;
		bg?: string;
	} = $props();

	const label = $derived(
		Array.isArray(content)
			? new StyledText(
					content.map((part) => ({
						__isChunk: true,
						text: part.text,
						fg: parseColor(part.fg),
					})),
				)
			: content,
	);
</script>

{#if content.length}
	<text
		position="absolute"
		{...
			position === 'bottom-left'
				? { bottom: -1, left: 1 }
				: position === 'top-right'
					? { top: -1, right: 1 }
					: { top: -1, left: position.left }
		}
		selectable={typeof position === 'object' ? false : undefined}
		{fg}
		{bg}
		content={label}
	></text>
{/if}
