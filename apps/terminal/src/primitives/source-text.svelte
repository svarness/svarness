<script lang="ts">
	import {
		highlight,
		token_style,
		type Theme,
	} from '@svarness/presentation';
	import {
		createTextAttributes,
		parseColor,
		StyledText,
		type StyleAttrs,
		type TextRenderable,
	} from 'opentui-svelte/core';

	let {
		text,
		language,
		line,
		center_line,
		theme,
	}: {
		text: string;
		language?: string;
		line?: number;
		center_line?: (target: TextRenderable, line: number) => void;
		theme: Theme;
	} = $props();

	function focus_line({
		renderable,
	}: {
		renderable: TextRenderable;
	}) {
		if (line) center_line?.(renderable, line);
	}

	const segments = $derived(highlight(text, language));

	const content = $derived(
		new StyledText(
			segments.map(({ text, token }) => {
				const style: StyleAttrs = token_style(token, theme);

				return {
					__isChunk: true,
					text,
					fg: parseColor(style.fg ?? theme.text),
					attributes: createTextAttributes(style),
				};
			}),
		),
	);
</script>

{#if line}
	<line-number
		flexShrink={0}
		fg={theme.muted}
		bg={theme.surface}
		lineColors={
			new Map([
				[
					line - 1,
					{ gutter: theme.background, content: theme.background },
				],
			])
		}
	>
		<text
			flexGrow={1}
			whiteSpace="pre"
			wrapMode="word"
			{content}
			{@attach focus_line}
		/>
	</line-number>
{:else}
	<text flexShrink={0} whiteSpace="pre" wrapMode="word" {content} />
{/if}
