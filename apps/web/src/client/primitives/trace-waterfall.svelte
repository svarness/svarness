<script lang="ts">
	import CornerDownRight from '@lucide/svelte/icons/corner-down-right';
	import type { TraceRun } from '@svarness/domain';
	import {
		clock_text,
		money,
		span_time_text,
		time_bar,
		trace_hash,
		trace_ticks,
		type VisiblePrompt,
	} from '@svarness/presentation';

	import Tooltips from './tooltips.svelte';

	let {
		prompt,
		run,
		session,
		selected,
		by_cost,
		running,
	}: {
		running: boolean;
		prompt: VisiblePrompt;
		run: TraceRun;
		session: string | undefined;
		selected: number | undefined;
		by_cost: boolean;
	} = $props();

	const whole = $derived(
		time_bar(run.started_at, run.ended_at, prompt.from, prompt.to),
	);

	function reveal(row: HTMLElement) {
		row.scrollIntoView({ block: 'nearest', behavior: 'instant' });
	}
</script>

<section class="trace-axis muted" aria-hidden="true">
	<span>Time from prompt start</span>
	<span class="trace-track">
		{#each
			trace_ticks(prompt.to - prompt.from) as tick (tick.percent)
		}
			<span
				class={['trace-tick', { end: tick.percent === 100 }]}
				style:left="{tick.percent}%"
			>
				{tick.label}
			</span>
		{/each}
		<span
			class="trace-bar"
			style:left="{whole.left}%"
			style:width="{whole.width}%"
		></span>
	</span>
	<span class="trace-time">
		{by_cost ? 'Cost / time' : 'Duration'}
	</span>
</section>
<Tooltips>
	{#snippet children(Trigger)}
		<ul class="trace-spans">
			{#each run.spans as span (span.id)}
				{const current = $derived(span.id === selected)}
				{const place = $derived(
					time_bar(
						span.started_at,
						span.ended_at ?? run.ended_at,
						prompt.from,
						prompt.to,
					),
				)}
				<li>
					<Trigger
						payload="{span.name} · {clock_text(span.started_at)}"
					>
						{#snippet child({ props })}
							<a
								{...props}
								{@attach current && reveal}
								class={[
									'trace-span',
									span.kind,
									{ failed: span.failed, selected: current },
								]}
								href={trace_hash({ session, span: span.id })}
								aria-current={current ? 'true' : undefined}
							>
								<span class="trace-name">
									<small>
										{#if span.parent_id !== undefined}
											<CornerDownRight />
										{/if}{span.kind}
									</small>
									<span>{span.failed ? '✗ ' : ''}{span.name}</span>
									{#if span.interrupted}
										<small class="warning">Interrupted</small>
									{/if}
								</span>
								<span class="trace-track" aria-hidden="true">
									<span
										class={[
											'trace-bar',
											{ open: span.ended_at === null },
										]}
										style:left="{place.left}%"
										style:width="{place.width}%"
									></span>
								</span>
								<span class="trace-time muted">
									{#if running && span.ended_at === null}
										{span_time_text(
											Math.max(0, run.ended_at - span.started_at),
										)}
									{:else if span.ended_at === null}
										No end
									{:else if by_cost && span.cost_usd !== null}
										{money(span.cost_usd)}
									{:else if span.duration_ms === null}
										Unknown
									{:else}
										{span_time_text(span.duration_ms)}
									{/if}
								</span>
							</a>
						{/snippet}
					</Trigger>
					{#if span.child_sessions.length}
						<ul
							class="trace-children"
							aria-label="Sessions started by {span.name}"
						>
							{#each span.child_sessions as child (child)}
								<li>
									<CornerDownRight />
									<a href={trace_hash({ session: child })}>
										Child session {child}
									</a>
								</li>
							{/each}
						</ul>
					{/if}
				</li>
			{/each}
		</ul>
	{/snippet}
</Tooltips>
