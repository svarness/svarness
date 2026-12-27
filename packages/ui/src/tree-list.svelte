<script lang="ts">
	import { tree_lines, type TreeEntry } from '@svarness/directives';
	import { block_theme, get_primitives } from './primitives.ts';
	import { text_of, view_tree } from './views.ts';

	let {
		entries,
		paths,
		title,
	}: {
		entries?: TreeEntry[];
		paths?: string[];
		title?: string;
	} = $props();

	const { Box, Text, Span } = get_primitives();
	const current = block_theme();
	const theme = $derived(current());
	const heading = $derived(text_of(title));
	const lines = $derived(tree_lines(entries ?? view_tree(paths)));
</script>

<Box flexShrink={0}>
	{#if heading}<Text fg={theme.text} bold content={heading} />{/if}
	{#if lines.length || entries}
		<Text fg={theme.text} pre>
			{#each lines as line, i (i)}
				<Span fg={theme.border}>
					{line.prefix}
				</Span>{#if line.folder}
					<Span fg={theme.accent} bold>
						{line.name}
					</Span>
				{:else}
					{line.name}
				{/if}{i + 1 < lines.length ? '\n' : ''}
			{/each}
		</Text>
	{/if}
	{#if !lines.length}
		<Text fg={theme.muted} content="Empty tree" />
	{/if}
</Box>
