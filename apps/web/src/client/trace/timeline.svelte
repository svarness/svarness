<script lang="ts">
	import Badge from '#lib/components/ui/badge/badge.svelte';
	import * as Card from '#lib/components/ui/card/index.ts';
	import * as Collapsible from '#lib/components/ui/collapsible/index.ts';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import type { TraceRun } from '@svarness/domain';
	import {
		clock_text,
		money,
		span_time_text,
		trace_rerun_text,
		trace_rewound_text,
		trace_undone_text,
		type TraceExplorer,
		type VisiblePrompt,
	} from '@svarness/presentation';
	import Tokens from '../primitives/tokens.svelte';
	import TraceWaterfall from '../primitives/trace-waterfall.svelte';

	let {
		prompt,
		session,
		selected,
		view,
		active_turn,
	}: {
		active_turn?: string;
		prompt: VisiblePrompt;
		session: string | undefined;
		selected: number | undefined;
		view: TraceExplorer;
	} = $props();

	const reverted_text = {
		undo: trace_undone_text,
		rewind: trace_rewound_text,
	};

	const notes = (reverted: TraceRun['reverted'], again: boolean) =>
		[reverted && reverted_text[reverted], again && trace_rerun_text]
			.filter(Boolean)
			.join('. ');
</script>

<Card.Root
	role="region"
	class="trace-prompt"
	aria-label="Prompt {prompt.ordinal + 1}"
>
	<Card.Title>
		Prompt {prompt.ordinal + 1}
		<span class="muted">{clock_text(prompt.from)}</span>
		<span class="muted">
			{span_time_text(prompt.to - prompt.from)}
		</span>
	</Card.Title>
	{#each prompt.runs as run (run.turn_id)}
		{const open = $derived(view.open(run, selected))}
		{const running = $derived(run.turn_id === active_turn)}
		{const note = $derived(notes(run.reverted, run.number > 1))}
		<Collapsible.Root
			{open}
			onOpenChange={(next) => view.set_open(run, next)}
		>
			<Collapsible.Trigger class="trace-run-head">
				<strong>
					<ChevronRight class="group-aria-expanded:rotate-90" /> Run
					{run.number}
				</strong>
				{#if run.failures}
					<Badge variant="destructive">{run.failures} failed</Badge>
				{/if}
				{#if run.interrupted}
					<Badge variant="warning">Interrupted</Badge>
				{/if}
				{#if running || run.unfinished}
					<Badge variant={running ? 'success' : 'default'}>
						{running ? 'Running' : 'No end event'}
					</Badge>
				{/if}
				{#if note}<span class="warning">{note}</span>{/if}
				<span class="trace-stats muted">
					<span>{run.requests} requests</span>
					<span>{run.tools} direct tool calls</span>
					{#if run.nested_tools}
						<span>{run.nested_tools} nested</span>
					{/if}
				</span>
				<span class="trace-stats muted">
					<Tokens
						input={run.input_tokens}
						output={run.output_tokens}
					/>
					{#if run.cost_usd}<span>{money(run.cost_usd)}</span>{/if}
				</span>
				<span class="trace-elapsed">
					{span_time_text(run.ended_at - run.started_at)} elapsed
				</span>
			</Collapsible.Trigger>
			<Collapsible.Content>
				{#if open}
					<TraceWaterfall
						{prompt}
						{run}
						{session}
						{selected}
						{running}
						by_cost={view.order === 'cost'}
					/>
				{/if}
			</Collapsible.Content>
		</Collapsible.Root>
	{/each}
</Card.Root>
