<script lang="ts">
	import Button from '#lib/components/ui/button/button.svelte';
	import type { ComponentProps } from 'svelte';

	let {
		children,
		'aria-current': current,
		...rest
	}: ComponentProps<typeof Button> = $props();
</script>

<Button variant="ghost" aria-current={current} {...rest}>
	{@render children?.()}
	{#if current}
		<span aria-hidden="true" class="nav-cursor"></span>
	{/if}
</Button>
