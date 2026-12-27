<script lang="ts">
	import type { ObservabilityTool } from '@svarness/domain';
	import { duration_text } from '@svarness/presentation';
	import { defaultChartPadding } from 'layerchart';
	import { BarChart } from 'layerchart/svg';

	let {
		tools,
		field,
	}: {
		tools: ObservabilityTool[];
		field: 'total_ms' | 'p95_ms';
	} = $props();

	const label = $derived(
		field === 'total_ms' ? 'Total time' : 'p95 duration',
	);

	function shorten(name: string) {
		const text = tools.find((t) => t.name === name)?.label ?? name;

		return text.length > 20 ? text.slice(0, 19) + '…' : text;
	}
</script>

{#if tools.length}
	<div
		role="group"
		aria-label="{label} by tool"
		style:height="{Math.max(8, tools.length * 2 + 3)}rem"
	>
		<BarChart
			data={tools}
			y="name"
			x={field}
			orientation="horizontal"
			series={[{ key: field, label, color: 'var(--accent)' }]}
			bandPadding={0.45}
			props={{
				bars: { radius: 4, strokeWidth: 0 },
				xAxis: { format: duration_text, ticks: 4 },
				yAxis: { format: shorten },
				tooltip: { item: { format: duration_text } },
			}}
			padding={defaultChartPadding({ left: 170, bottom: 24 })}
		/>
		<ul class="chart-values">
			{#each tools as tool (tool.name)}
				<li>
					{tool.label ?? tool.name}: {duration_text(tool[field])}
				</li>
			{/each}
		</ul>
	</div>
{:else}
	<p class="muted">No tool calls yet.</p>
{/if}
