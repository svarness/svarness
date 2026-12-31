<script lang="ts">
	import type { ThemeColors } from '@svarness/presentation';
	import { reply_parts } from '../reply/parts.ts';
	import CheckOutput from './output.svelte';

	let { theme }: { theme: ThemeColors } = $props();

	const parts = reply_parts();
	const check = $derived(parts?.check());
</script>

{#if check}
	<CheckOutput
		{theme}
		command={check.command}
		exit_code={check.exitCode}
		output={check.output}
	/>
{/if}
