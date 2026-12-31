<script lang="ts">
	import { view_cut_text } from '@svarness/presentation';
	import { Text } from '../../primitives/index.ts';
	import { block_theme } from '../context.ts';

	let { cut }: { cut?: unknown } = $props();

	const theme = block_theme();
</script>

{#if cut === true}
	<Text fg={theme().warning} content={view_cut_text} />
{/if}
