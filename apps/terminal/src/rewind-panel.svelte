<script lang="ts">
	import type { Turn } from '@svarness/domain';
	import {
		picker_rows,
		type RewindChoice,
		type Theme,
	} from '@svarness/presentation';
	import { use_dimensions } from './dimensions.ts';
	import RewindPanel from './ui/rewind-panel.svelte';

	let {
		turns,
		theme,
		onchoose,
		onclose,
	}: {
		turns: readonly Turn[];
		theme: Theme;
		onchoose: (turn_index: number, action: RewindChoice) => void;
		onclose: () => void;
	} = $props();

	const dimensions = use_dimensions();

	const rows = $derived(picker_rows(dimensions.height));
</script>

<RewindPanel {turns} {theme} {rows} {onchoose} {onclose} />
