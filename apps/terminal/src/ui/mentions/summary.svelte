<script lang="ts">
	import {
		clip_segments,
		mention_parts,
		type ThemeColors,
	} from '@svarness/presentation';
	import { Span, Text, text_width } from '../../primitives/index.ts';

	let {
		draft,
		theme,
		width,
	}: { draft: string; theme: ThemeColors; width: number } = $props();

	const names = $derived(
		mention_parts(draft).flatMap(({ path }) => {
			if (!path) return [];
			const name = path.replace(/\/$/, '').split('/').at(-1);

			return [name + (path.endsWith('/') ? '/' : '')];
		}),
	);

	const summary = $derived(
		clip_segments(
			[{ text: names.join(' • ') }],
			Math.max(1, width - 18),
			text_width,
		)
			.map((s) => s.text)
			.join(''),
	);
</script>

{#if names.length && !draft.trimStart().startsWith('/')}
	<Text fg={theme.muted} pre>
		<Span fg={theme.accent} bold>References:</Span>{summary}
	</Text>
{/if}
