<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.ts';
	import type { ContextBreakdown } from '@svarness/domain';
	import { context_gauge } from '@svarness/domain';
	import { compact, meter_text } from '@svarness/presentation';

	let { context }: { context: ContextBreakdown } = $props();
</script>

<Card.Root>
	<Card.Title>Context</Card.Title>
	<p class="muted">
		{context.window
			? meter_text(context_gauge(context.used, context.window))
			: `${compact(context.used)} tokens`}
		at the last request. The breakdown scales the estimate ({compact(
			context.estimated,
		)}
		tokens) to the actual input count.
	</p>
	<ul class="context-parts">
		{#each context.parts as part (part.label)}
			<li>
				<span class="amount">{compact(part.tokens)}</span>
				<span
					class="share"
					style:width="{(part.tokens / Math.max(1, context.used)) *
					12}rem"
				></span>
				<span class="label">{part.label}</span>
			</li>
		{/each}
	</ul>
</Card.Root>
