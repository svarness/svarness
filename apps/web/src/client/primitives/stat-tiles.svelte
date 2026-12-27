<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.ts';
	import Tokens, {
		token_label,
		type TokenCounts,
	} from './tokens.svelte';
	import Tooltips from './tooltips.svelte';

	let {
		label,
		stats,
	}: {
		label: string;
		stats: readonly {
			label: string;
			value: string | number;
			detail: string | TokenCounts;
			danger?: boolean;
		}[];
	} = $props();
</script>

<dl class="stat-tiles" aria-label={label}>
	<Tooltips>
		{#snippet children(Trigger)}
			{#each stats as stat (stat.label)}
				<Card.Root>
					<dt>{stat.label}</dt>
					<dd>
						{stat.value}
						<Trigger
							payload={
								typeof stat.detail === 'string'
									? stat.detail
									: token_label(stat.detail)
							}
						>
							{#snippet child({ props })}
								<small {...props} class={{ danger: stat.danger }}>
									{#if typeof stat.detail === 'string'}
										{stat.detail}
									{:else}
										<Tokens {...stat.detail} />
									{/if}
								</small>
							{/snippet}
						</Trigger>
					</dd>
				</Card.Root>
			{/each}
		{/snippet}
	</Tooltips>
</dl>
