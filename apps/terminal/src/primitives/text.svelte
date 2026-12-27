<script lang="ts">
	import type { TextProps } from '@svarness/ui';
	import { MouseButton } from 'opentui-svelte/core';

	let {
		fg,
		bg,
		bold,
		italic,
		pre,
		wrap,
		selectable,
		onclick,
		content,
		children,
	}: TextProps = $props();
</script>

<text
	{fg}
	{bg}
	flexShrink={0}
	whiteSpace={pre ? 'pre' : 'normal'}
	wrapMode={wrap ? 'word' : undefined}
	selectable={onclick ? false : selectable}
	onMouseDown={
		onclick
			? (e) => {
					if (e.button === MouseButton.LEFT) onclick();
				}
			: undefined
	}
>
	{#if bold || italic}
		<span {bold} {italic}>
			{#if children}{@render children()}{:else}{content}{/if}
		</span>
	{:else if children}
		{@render children()}
	{:else}
		{content}
	{/if}
</text>
