<script lang="ts">
	import type { ObservabilityDay } from '@svarness/domain';
	import { money } from '@svarness/presentation';
	import { defaultChartPadding } from 'layerchart';
	import { BarChart } from 'layerchart/svg';

	let {
		days,
		field,
		label,
	}: {
		days: ObservabilityDay[];
		field: 'cost_usd' | 'turns';
		label: string;
	} = $props();

	const format = $derived(field === 'cost_usd' ? money : String);

	const axis_label = (value: number) =>
		field === 'turns' && !Number.isInteger(value)
			? ''
			: format(value);

	const color = $derived(
		field === 'cost_usd' ? 'var(--accent)' : 'var(--user)',
	);
</script>

{#if days.length}
	<div class="daily-chart" role="group" aria-label={label}>
		<BarChart
			data={days}
			x="day"
			y={field}
			series={[{ key: field, label, color }]}
			bandPadding={days.length > 10 ? 0.3 : 0.5}
			props={{
				bars: { radius: 4, strokeWidth: 0 },
				xAxis: { format: (day: string) => day.slice(5), ticks: 7 },
				yAxis: { format: axis_label, ticks: 4 },
				tooltip: { item: { format } },
			}}
			padding={defaultChartPadding({ left: 64, bottom: 24 })}
		/>
		<ul class="chart-values">
			{#each days as row (row.day)}
				<li>{row.day}: {format(row[field])}</li>
			{/each}
		</ul>
	</div>
{:else}
	No daily activity.
{/if}
