<script lang="ts" module>
	import { cn, type WithElementRef } from '#lib/utils.ts';
	import type {
		HTMLAnchorAttributes,
		HTMLButtonAttributes,
	} from 'svelte/elements';
	import { tv, type VariantProps } from 'tailwind-variants';

	const button_variants = tv({
		base: 'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50',
		variants: {
			variant: {
				default:
					'border border-solid border-border bg-secondary px-2.5 py-1 text-foreground hover:border-ring',
				ghost:
					'relative px-3 py-1.5 text-muted-foreground no-underline hover:bg-secondary hover:text-primary [&[aria-current]]:text-primary',
				link: 'gap-1 text-link underline underline-offset-2',
			},
		},
		defaultVariants: { variant: 'default' },
	});

	type ButtonProps = WithElementRef<HTMLButtonAttributes> &
		WithElementRef<HTMLAnchorAttributes> &
		VariantProps<typeof button_variants>;
</script>

<script lang="ts">
	let {
		class: class_name,
		variant,
		ref = $bindable(null),
		href,
		type = 'button',
		disabled,
		children,
		...rest
	}: ButtonProps = $props();

	const classes = $derived(
		cn(button_variants({ variant }), class_name),
	);
</script>

{#if href}
	<a
		bind:this={ref}
		data-slot="button"
		class={classes}
		href={disabled ? undefined : href}
		aria-disabled={disabled}
		role={disabled ? 'link' : undefined}
		tabindex={disabled ? -1 : undefined}
		{...rest}
	>
		{@render children?.()}
	</a>
{:else}
	<button
		bind:this={ref}
		data-slot="button"
		class={classes}
		{type}
		{disabled}
		{...rest}
	>
		{@render children?.()}
	</button>
{/if}
