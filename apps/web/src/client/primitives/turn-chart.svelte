<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.ts';
	import {
		duration_text,
		type TraceActivity,
	} from '@svarness/presentation';
	import { defaultChartPadding } from 'layerchart';
	import { BarChart } from 'layerchart/svg';

	let { turns }: { turns: TraceActivity['turns'] } = $props();

	const series = [
		{ key: 'model_elapsed_ms', label: 'Model', color: 'var(--user)' },
		{
			key: 'tool_elapsed_ms',
			label: 'Tools',
			color: 'var(--accent)',
		},
		{
			key: 'check_elapsed_ms',
			label: 'Checks',
			color: 'var(--warning)',
		},
		{ key: 'overlap_ms', label: 'Overlap', color: 'var(--success)' },
		{
			key: 'unattributed_ms',
			label: 'Unattributed',
			color: 'color-mix(in srgb, var(--muted) 60%, transparent)',
		},
	] as const;

	const visible = $derived(
		series.filter(
			({ key }) =>
				key !== 'overlap_ms' || turns.some((t) => t.overlap_ms > 0),
		),
	);

	const headers = $derived(
		new Map(
			turns.map((turn) => [
				turn.label,
				`Turn ${turn.label}: ${[
					turn.interrupted && 'Interrupted',
					turn.running && 'Running',
					!turn.running && turn.unfinished && 'No end event',
					`${duration_text(turn.elapsed_ms)} elapsed`,
				]
					.filter(Boolean)
					.join(', ')}`,
			]),
		),
	);
</script>

<Card.Root
	role="region"
	class="turn-chart"
	aria-label="Elapsed time by turn"
>
	<Card.Header>
		<Card.Title>Elapsed time by turn</Card.Title>
		{#each visible as item (item.key)}
			<small style:--series={item.color}>{item.label}</small>
		{/each}
	</Card.Header>
	<div class="turn-plot">
		<BarChart
			data={turns}
			x="label"
			seriesLayout="stack"
			series={visible}
			bandPadding={turns.length > 15 ? 0.25 : 0.5}
			props={{
				bars: { radius: 2, strokeWidth: 0 },
				yAxis: { format: duration_text, ticks: 4 },
				tooltip: {
					header: {
						format: (label: string) => headers.get(label) ?? label,
					},
					item: { format: duration_text },
					hideTotal: true,
				},
			}}
			padding={defaultChartPadding({ left: 62, bottom: 24 })}
		/>
	</div>
	<ul class="chart-values">
		{#each turns as turn (turn.run.turn_id)}
			<li>
				{headers.get(turn.label)}.
				{visible
					.map(
						({ key, label }) =>
							`${label}: ${duration_text(turn[key])}`,
					)
					.join(' • ')}
			</li>
		{/each}
	</ul>
	<small class="muted">
		Parallel calls count once. Unattributed time falls outside
		completed calls.
	</small>
</Card.Root>
