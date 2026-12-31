<script lang="ts">
	import { safe_href } from '@svarness/domain';
	import type { Snippet } from 'svelte';
	import { Link, Span } from '../../primitives/index.ts';
	import { text_of } from '../views.ts';

	let {
		href,
		fg,
		children,
	}: { href?: unknown; fg?: unknown; children?: Snippet } = $props();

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
