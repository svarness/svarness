<script lang="ts">
	import Badge from '#lib/components/ui/badge/badge.svelte';
	import * as Card from '#lib/components/ui/card/index.ts';
	import Input from '#lib/components/ui/input/input.svelte';
	import type { ObservabilityTools } from '@svarness/domain';
	import {
		ago,
		compact,
		duration_text,
		failures_title,
		no_failures_text,
		observability_empty,
		percent_text,
		plain_log,
		trace_hash,
	} from '@svarness/presentation';
	import LogText from '../log-text.svelte';
	import ActivityTable from '../primitives/activity-table.svelte';
	import StatTiles from '../primitives/stat-tiles.svelte';
	import ToolChart from '../primitives/tool-chart.svelte';
	import Tooltips from '../primitives/tooltips.svelte';
	import { project_label } from './report.ts';

	let { data }: { data: ObservabilityTools } = $props();

	const tools = $derived(data.tools);

	const counts = (tools: ObservabilityTools['tools']) => ({
		calls: tools.reduce((sum, tool) => sum + tool.calls, 0),
		errors: tools.reduce((sum, tool) => sum + tool.errors, 0),
	});

	const { calls, errors } = $derived(counts(tools));
	const nested = $derived(counts(data.nested_tools));

	const scripts = $derived(
		tools.find((tool) => tool.name === 'codemode'),
	);

	const metrics = $derived(data.scripts);

	const total = $derived(
		tools.reduce((sum, tool) => sum + tool.total_ms, 0),
	);

	const worst = $derived(
		tools.toSorted((a, b) => b.errors - a.errors)[0],
	);

	const slowest = $derived(
		tools.toSorted((a, b) => b.p95_ms - a.p95_ms).slice(0, 12),
	);

	const calls_label = $derived(calls === 1 ? 'call' : 'calls');

	const stats = $derived([
		{
			label: 'Direct tools used',
			value: tools.length,
			detail: `${compact(calls)} ${calls_label}`,
		},
		{
			label: 'Failed direct calls',
			value: errors,
			detail: worst?.errors
				? `Most from ${worst.label ?? worst.name} (${worst.errors})`
				: 'No failed direct calls',
			danger: errors > 0,
		},
		{
			label: 'Direct error rate',
			value: percent_text(calls ? errors / calls : 0),
			detail: `${errors} of ${calls} ${calls_label}`,
		},
		{
			label: 'Direct tool time',
			value: duration_text(total),
			detail: calls
				? `${duration_text(total / calls)} per call`
				: '–',
		},
	]);

	let query = $state('');

	const failures = $derived.by(() => {
		const needle = query.trim().toLowerCase();

		return data.failures.filter(
			(f) =>
				!needle ||
				[
					f.tool_name,
					f.label ?? '',
					f.workspace,
					f.session_id,
					f.turn_id,
					f.call_id,
					plain_log(f.error_text),
				].some((part) => part.toLowerCase().includes(needle)),
		);
	});

	const headings = [
		'Tool',
		'Calls',
		'Errors',
		'p50',
		'p95',
		'Max',
		'Total time',
	];

	const rows = (tools: ObservabilityTools['tools']) =>
		tools.map((tool) => ({
			id: tool.name,
			failed: tool.errors > 0,
			cells: [
				{
					value: tool.label ?? tool.name,
					title: tool.label ? tool.name : undefined,
				},
				{ value: tool.calls },
				{
					value: tool.errors,
					text: tool.errors
						? `${tool.errors} (${percent_text(tool.errors / tool.calls)})`
						: '0',
					danger: tool.errors > 0,
				},
				...[tool.p50_ms, tool.p95_ms, tool.max_ms, tool.total_ms].map(
					(value) => ({ value, text: duration_text(value) }),
				),
			],
		}));
</script>

{#if !tools.length && !data.nested_tools.length}
	<p class="muted">{observability_empty}</p>
{:else}
	<StatTiles label="Tool totals" {stats} />
	{#if scripts || nested.calls}
		<Card.Root role="region" aria-label="Code Mode">
			<Card.Header>
				<Card.Title>Code Mode</Card.Title>
				<span>
					Completed scripts:
					{scripts?.calls ?? 0} ({scripts?.errors ?? 0} failed)
				</span>
				<span>
					Nested calls: {nested.calls} ({nested.errors} failed)
				</span>
			</Card.Header>
			{#if metrics && scripts}
				<dl
					class="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3 xl:grid-cols-[1.6fr_repeat(5,1fr)]"
				>
					{#each
						[
							[
								'Succeeded with failed calls',
								metrics.succeeded_with_failures,
							],
							['Queue time', duration_text(metrics.queue_ms)],
							['Worker startup', duration_text(metrics.startup_ms)],
							['Worker reuses', metrics.reused],
							[
								'Bytes processed',
								metrics.input_bytes.toLocaleString(),
							],
							[
								'Bytes returned',
								metrics.output_bytes.toLocaleString(),
							],
						] as [label, value] (label)
					}
						<div class="flex flex-col justify-between gap-1">
							<dt class="muted">{label}</dt>
							<dd class="m-0 font-semibold">{value}</dd>
						</div>
					{/each}
				</dl>
				{#if metrics.runs !== scripts.calls}
					<p class="muted mt-2 text-sm">
						Metrics available for {metrics.runs} of
						{scripts.calls} completed scripts.
					</p>
				{/if}
			{:else}
				<p class="muted">
					Script metrics unavailable for this range.
				</p>
			{/if}
		</Card.Root>
	{/if}
	<div class="report-grid">
		<Card.Root>
			<Card.Header>
				<Card.Title>{failures_title}</Card.Title>
				<Input
					type="search"
					aria-label="Search failures"
					placeholder="Search failures"
					bind:value={query}
				/>
			</Card.Header>
			<Tooltips>
				{#snippet children(Trigger)}
					<ul class="failures">
						{#each failures as f (f.span_id)}
							<li>
								<Trigger
									payload="{f.workspace} · {new Date(
										f.ts,
									).toLocaleString()}"
								>
									{#snippet child({ props })}
										<a
											{...props}
											href={trace_hash({
												session: f.session_id,
												span: f.span_id,
											})}
										>
											<strong>{f.label ?? f.tool_name}</strong>
											{#if f.tool_scope === 'nested'}
												<Badge>Nested</Badge>
											{/if}
											{#if f.exit_code !== null}
												<Badge variant="destructive">
													exit {f.exit_code}
												</Badge>
											{/if}
											<time>{ago(f.ts, Date.now())}</time>
											<small class="muted">
												{project_label(f.workspace)} › session
												{f.session_id.slice(0, 8)} › turn
												{f.turn_id.slice(0, 8)} › call {f.call_id}
											</small>
											<pre><LogText
													text={f.error_text ||
														'No error output recorded.'}
												/></pre>
										</a>
									{/snippet}
								</Trigger>
							</li>
						{:else}
							<li class="muted">
								{data.failures.length
									? 'No matching failures.'
									: no_failures_text}
							</li>
						{/each}
					</ul>
				{/snippet}
			</Tooltips>
		</Card.Root>
		<Card.Root>
			<Card.Title>Slowest direct tools (p95)</Card.Title>
			<ToolChart tools={slowest} field="p95_ms" />
		</Card.Root>
	</div>
	<Card.Root class="tool-table">
		<Card.Title>Direct tool calls</Card.Title>
		<ActivityTable
			label="tools"
			{headings}
			rows={rows(tools)}
			initial={headings.length - 1}
		/>
	</Card.Root>
	{#if data.nested_tools.length}
		<Card.Root class="tool-table">
			<Card.Title>Nested codemode calls</Card.Title>
			<ActivityTable
				label="nested calls"
				{headings}
				rows={rows(data.nested_tools)}
				initial={headings.length - 1}
			/>
		</Card.Root>
	{/if}
{/if}
