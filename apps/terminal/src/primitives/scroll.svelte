<script lang="ts">
	import { scroll_options } from '@svarness/app/scroll-bar';
	import type { ScrollProps } from './types.ts';

	let { children, scrollbar, ...rest }: ScrollProps = $props();

	const bar = $derived(
		scrollbar
			? scroll_options(
					{ muted: scrollbar.thumb, surface: scrollbar.track },
					scrollbar.track,
				)
			: undefined,
	);
</script>

<scrollbox {...rest} scrollX={false} scrollbarOptions={bar}>
	{@render children?.()}
</scrollbox>
