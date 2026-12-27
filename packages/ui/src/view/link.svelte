<script lang="ts">
	import { safe_href } from '@svarness/views/runtime';
	import type { Snippet } from 'svelte';
	import { get_primitives } from '../primitives.ts';
	import { text_of } from '../views.ts';

	let {
		href,
		fg,
		children,
	}: { href?: unknown; fg?: unknown; children?: Snippet } = $props();

	const { Link, Span } = get_primitives();

	const target = $derived(safe_href(href));
</script>

{#if target}
	<Link href={target} fg={text_of(fg) || undefined}>
		{@render children?.()}
	</Link>
{:else}
	<Span fg={text_of(fg) || undefined}>
		{@render children?.()}
	</Span>
{/if}
