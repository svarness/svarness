<script lang="ts">
	import { highlight } from '@svarness/presentation';

	let { code, language }: { code: string; language?: string } =
		$props();

	const segments = $derived(highlight(code, language));
</script>

<code>
	{#each segments as segment, i (i)}
		{#if segment.token}
			<span class="tok-{segment.token}">
				{segment.text}
			</span>
		{:else}
			{segment.text}
		{/if}
	{/each}
</code>
