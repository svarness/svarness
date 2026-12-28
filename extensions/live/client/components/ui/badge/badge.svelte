<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	export const badge_variants = tv({
		base: 'inline-flex w-fit items-center gap-1 whitespace-nowrap rounded-md bg-current/12 px-1.5 py-0.5 text-xs',
		variants: {
			variant: {
				default: 'text-muted-foreground',
				destructive: 'text-destructive',
				warning: 'text-warning',
				success: 'text-success',
			},
		},
		defaultVariants: {
			variant: 'default',
		},
	});

	export type BadgeVariant = VariantProps<
		typeof badge_variants
	>['variant'];
</script>

<script lang="ts">
	import { cn, type WithElementRef } from '#lib/utils.ts';
	import type { HTMLAnchorAttributes } from 'svelte/elements';

	let {
		ref = $bindable(null),
		href,
		class: class_name,
		variant = 'default',
		children,
		...rest
	}: WithElementRef<HTMLAnchorAttributes> & {
		variant?: BadgeVariant;
	} = $props();
</script>

<svelte:element
	this={href ? 'a' : 'span'}
	bind:this={ref}
	data-slot="badge"
	{href}
	class={cn(badge_variants({ variant }), class_name)}
	{...rest}
>
	{@render children?.()}
</svelte:element>
