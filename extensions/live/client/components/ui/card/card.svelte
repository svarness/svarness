<script lang="ts">
	import { cn, type WithElementRef } from '#lib/utils.ts';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		ref = $bindable(null),
		class: class_name,
		children,
		...rest
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> = $props();
</script>

<div
	bind:this={ref}
	data-slot="card"
	class={cn(
		'min-w-0 rounded-xl border border-solid border-input bg-card px-4 py-3 [corner-shape:squircle]',
		class_name,
	)}
	{...rest}
>
	{@render children?.()}
</div>
