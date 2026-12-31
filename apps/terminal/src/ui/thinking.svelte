<script lang="ts">
	import type { Thinking } from '@svarness/domain';
	import { MarkdownDocument } from '@svarness/markdown';
	import {
		thinking_header,
		type CodeColors,
	} from '@svarness/presentation';
	import { untrack } from 'svelte';
	import { Box, text_width } from '../primitives/index.ts';
	import ActivityRow from './activity-row.svelte';
	import Markdown from './markdown.svelte';
	import { set_reply_parts } from './reply/parts.ts';

	let {
		thinking,
		theme,
		streaming = false,
		width = 80,
	}: {
		thinking: Thinking;
		theme: CodeColors;
		streaming?: boolean;
		width?: number;
	} = $props();

	// Thinking is its own Markdown document, not a source of reply activity.
	set_reply_parts(undefined);

	const text = $derived(thinking.text);
	const live = $derived(streaming && thinking.ms === undefined);
	const doc = new MarkdownDocument();

	$effect.pre(() => {
		const current = text.trim();
		const done = !live;
		untrack(() => doc.sync(current, done));
	});
</script>

<Box flexShrink={0}>
	<ActivityRow item="thinking" {theme} tone="muted">
		{#snippet label(shown, marker)}
			{live
				? 'Thinking…'
				: thinking_header(text, thinking.ms ?? 0, {
						open: shown,
						width: width - text_width(marker),
						measure: text_width,
					})}
		{/snippet}
		<Markdown
			node={doc.root}
			{theme}
			fg={theme.muted}
			{width}
			streaming={live}
		/>
	</ActivityRow>
</Box>
