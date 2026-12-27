<script lang="ts">
	import { ansi_log } from '@svarness/presentation';

	let { text }: { text: string } = $props();

	const body = $derived(
		ansi_log(text, {
			accent: 'var(--accent)',
			danger: 'var(--danger)',
			muted: 'var(--muted)',
			success: 'var(--success)',
			warning: 'var(--warning)',
		}),
	);
</script>

{#each body.spans as span, i (i)}
	{#if span.style}
		<span
			style:color={span.style.fg}
			style:background-color={span.style.bg}
			style:font-weight={span.style.bold ? 'bold' : undefined}
			style:font-style={span.style.italic ? 'italic' : undefined}
			style:text-decoration={
				span.style.strike ? 'line-through' : undefined
			}
		>
			{span.text}
		</span>
	{:else}
		{span.text}
	{/if}
{:else}
	{body.text}
{/each}
