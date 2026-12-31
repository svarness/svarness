<script lang="ts">
	import type { SpanProps } from './types.ts';

	let { fg, bg, bold, italic, strike, children }: SpanProps =
		$props();
</script>

<span {fg} {bg} {bold} {italic} strikethrough={strike}>
	{@render children?.()}
</span>
