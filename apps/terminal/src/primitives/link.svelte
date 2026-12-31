<script lang="ts">
	import type { LinkProps } from './types.ts';

	let { href, fg, children }: LinkProps = $props();
</script>

<a href={href || undefined} {fg} underline>{@render children?.()}</a>
