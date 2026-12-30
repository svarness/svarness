<script lang="ts">
	import Button from '#lib/components/ui/button/button.svelte';
	import * as Card from '#lib/components/ui/card/index.ts';
	import { duration_text, trace_hash } from '@svarness/presentation';
	import { eval_cost, type eval_cases } from './evals.ts';

	let { cases }: { cases: ReturnType<typeof eval_cases> } = $props();
	let filter = $state<boolean>();

	const failures = $derived(
		filter ?? cases.some((row) => row.failures.length),
	);

	const visible = $derived(
		failures ? cases.filter((row) => row.failures.length) : cases,
	);
</script>

<Card.Root>
	<Card.Header>
		<Card.Title>
			Cases · {visible.length} of {cases.length}
		</Card.Title>
		<Button
			aria-pressed={failures}
			onclick={() => (filter = !failures)}
		>
			Failures only
		</Button>
	</Card.Header>
	{#each visible as row, i (row.name)}
		<details class="eval-case" open={i === 0}>
			<summary>
				{row.name}
				{#if row.mixed}
					<span class="warning">· Mixed results</span>
				{/if}
				<span class={row.failures.length ? 'danger' : 'success'}>
					· {row.attempts.length - row.failures.length} /
					{row.attempts.length} passed
				</span>
			</summary>
			{#each failures ? row.failures : row.attempts as attempt, j (j)}
				<div class="eval-attempt">
					<div>
						<strong class={attempt.passed ? 'success' : 'danger'}>
							{attempt.passed ? 'Pass' : 'Fail'} · #{attempt.attempt}
						</strong>
						{#if attempt.session_id}
							<a href={trace_hash({ session: attempt.session_id })}>
								View trace
							</a>
						{:else}
							<small class="muted">Trace unavailable</small>
						{/if}
					</div>
					<div>
						{attempt.model}
						{#each attempt.checks as check, k (k)}
							<small class={check.passed ? 'muted' : 'danger'}>
								{check.passed ? '✓' : '✗'} {check.name} ·
								{check.exit_code === null
									? 'no exit code'
									: `exit ${check.exit_code}`}
							</small>
						{/each}
						{#if attempt.error}
							<small class="danger">{attempt.error}</small>
						{/if}
					</div>
					<div>
						{eval_cost(attempt.cost_usd)} ·
						{duration_text(attempt.duration_ms)}
						<small class="muted">
							{attempt.input_tokens} in · {attempt.output_tokens} out
							· {attempt.rounds} rounds
						</small>
					</div>
				</div>
			{/each}
		</details>
	{:else}
		<p class="muted">No failed attempts.</p>
	{/each}
</Card.Root>
