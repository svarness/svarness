<script lang="ts">
	import {
		hint_spans,
		type KeyHints,
		type ThemeColors,
	} from '@svarness/presentation';
	import { text_width } from '../primitives/index.ts';
	import StyledText from './styled-text.svelte';

	let {
		hints,
		theme,
		width,
		onclick,
	}: {
		hints: KeyHints | string;
		theme: ThemeColors;
		width?: number;
		onclick?: () => void;
	} = $props();

	const spans = $derived(hint_spans(hints, width, text_width));
</script>

{#if width === undefined || width > 0}
	<StyledText {theme} fg={theme.muted} {onclick} {spans} />
{/if}
