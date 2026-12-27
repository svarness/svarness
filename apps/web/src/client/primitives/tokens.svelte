<script lang="ts" module>
	import { compact } from '@svarness/presentation';

	export type TokenCounts = { input: number; output: number };

	export const token_label = ({ input, output }: TokenCounts) =>
		`${compact(input)} input tokens, ${compact(output)} output tokens`;
</script>

<script lang="ts">
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';

	let { input, output }: TokenCounts = $props();
</script>

<span role="img" aria-label={token_label({ input, output })}>
	<ArrowUp />{compact(input)} <ArrowDown />{compact(output)}
</span>
