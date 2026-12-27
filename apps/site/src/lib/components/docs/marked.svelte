<script lang="ts">
	import { marked_parts } from '#lib/docs/highlight.ts';

	let { text, query }: { text: string; query: string } = $props();

	const parts = $derived(marked_parts(text, query));
</script>

{#each parts as part, index (index)}
	{#if part.found}
		<mark class="bg-(--warning)/35 text-inherit">
			{part.text}
		</mark>
	{:else}
		{part.text}
	{/if}
{/each}
