<script lang="ts">
	import Button from '#lib/components/ui/button/button.svelte';
	import * as Card from '#lib/components/ui/card/index.ts';
	import * as NativeSelect from '#lib/components/ui/native-select/index.ts';
	import * as Table from '#lib/components/ui/table/index.ts';
	import type { EvalReport } from '@svarness/domain';
	import {
		duration_text,
		observability_hash,
		type ObservabilityLocation,
	} from '@svarness/presentation';
	import StatTiles from '../primitives/stat-tiles.svelte';
	import EvalCases from './eval-cases.svelte';
	import {
		compare_evals,
		eval_cases,
		eval_cost,
		eval_date,
	} from './evals.ts';

	let {
		reports,
		where,
	}: { reports: EvalReport[]; where: ObservabilityLocation } =
		$props();

	let selected = $state('');
	let baseline = $state('');

	const run = $derived(
		reports.find((r) => r.file === selected) ?? reports[0],
	);

	const prior = $derived(
		reports.find((r) => r.file === baseline && r !== run),
	);

	const comparison = $derived(
		prior && run ? compare_evals(prior, run) : undefined,
	);

	const cases = $derived(eval_cases(run?.runs ?? []));

	const failures = $derived(
		cases.reduce((sum, row) => sum + row.failures.length, 0),
	);

	const affected = $derived(
		cases.filter((row) => row.failures.length).length,
	);

	const stats = $derived(
		run
			? [
					{
						label: 'Cases',
						value: cases.length,
						detail: `${cases.filter((row) => row.mixed).length} with mixed results`,
					},
					{
						label: 'Attempts passed',
						value: `${run.runs.length - failures} / ${run.runs.length}`,
						detail:
							run.models.length === 1
								? '1 model or strategy'
								: `${run.models.length} models or strategies`,
					},
					{
						label: 'Failed attempts',
						value: failures,
						detail:
							affected === 1
								? '1 case affected'
								: `${affected} cases affected`,
						danger: failures > 0,
					},
					{
						label: 'Reported cost',
						value: eval_cost(
							run.models.reduce((sum, row) => sum + row.cost_usd, 0),
						),
						detail: 'Includes failed attempts',
					},
				]
			: [],
	);
</script>

{#snippet choice(report: EvalReport)}
	<NativeSelect.Option value={report.file}>
		{eval_date(report.started_at)} · {report.runs.length}
		{report.runs.length === 1 ? 'attempt' : 'attempts'}
	</NativeSelect.Option>
{/snippet}

{#snippet results(rows: EvalReport[], history: boolean)}
	<Table.Root aria-label={history ? 'Eval history' : 'Eval models'}>
		<Table.Header>
			<Table.Row>
				{#if history}<Table.Head>Run</Table.Head>{/if}
				<Table.Head>Model or strategy</Table.Head>
				{#each
					[
						'Passed',
						'Pass rate',
						'Checks',
						'Cost',
						'Cost / pass',
						'Avg time',
					] as name (name)
				}
					<Table.Head class="text-right">{name}</Table.Head>
				{/each}
			</Table.Row>
		</Table.Header>
		<Table.Body>
			{#each rows as report, i (i)}
				{#each report.models as model, j (j)}
					<Table.Row>
						{#if history}
							<Table.Cell>
								<Button
									variant="link"
									title={report.file}
									onclick={() => {
										selected = report.file;
										baseline = '';
									}}
								>
									{eval_date(report.started_at)}
								</Button>
							</Table.Cell>
						{/if}
						<Table.Cell class="eval-name">
							{model.model}
							{#if !history && rows.length > 1}
								<small class="muted block">
									{report === run ? 'Selected run' : 'Baseline'}
								</small>
							{/if}
						</Table.Cell>
						<Table.Cell class="text-right">
							{model.passes} / {model.runs}
						</Table.Cell>
						<Table.Cell class="text-right">
							{(100 * model.all_pass_rate).toFixed(1)}%
						</Table.Cell>
						<Table.Cell class="text-right">
							{(100 * model.check_pass_rate).toFixed(1)}%
						</Table.Cell>
						<Table.Cell class="text-right">
							{eval_cost(model.cost_usd)}
						</Table.Cell>
						<Table.Cell class="text-right">
							{eval_cost(model.cost_per_pass_usd)}
						</Table.Cell>
						<Table.Cell class="text-right">
							{duration_text(model.mean_duration_ms)}
						</Table.Cell>
					</Table.Row>
				{/each}
			{/each}
		</Table.Body>
	</Table.Root>
{/snippet}

{#if !run}
	<p class="muted">
		No saved evals for this project in this range.
		{#if where.range !== 'all'}
			<a href={observability_hash({ ...where, range: 'all' })}>
				Show all dates
			</a>
		{/if}
	</p>
	<p>
		Reports are read from <code>.svarness/eval-results/</code> and
		<code>eval-results/</code>.
	</p>
{:else}
	<div class="filters eval-filters">
		<label>
			Run
			<NativeSelect.Root
				aria-label="Eval run"
				value={run.file}
				onchange={(event) => {
					selected = event.currentTarget.value;
					if (selected === baseline) baseline = '';
				}}
			>
				{#each reports as report, i (i)}
					{@render choice(report)}
				{/each}
			</NativeSelect.Root>
		</label>
		{#if reports.length > 1}
			<label>
				Compare with
				<NativeSelect.Root
					aria-label="Compare with"
					bind:value={baseline}
				>
					<NativeSelect.Option value="">
						No baseline
					</NativeSelect.Option>
					{#each reports as report, i (i)}
						{#if report !== run}{@render choice(report)}{/if}
					{/each}
				</NativeSelect.Root>
			</label>
		{/if}
	</div>
	<p class="muted eval-name">
		{run.file}{run.skill ? ` · Skill: ${run.skill}` : ''}{run.thinking
			? ` · Thinking: ${run.thinking}`
			: ''}
	</p>
	<StatTiles label="Eval totals" {stats} />
	{#if comparison}
		<Card.Root>
			<Card.Title>Baseline → selected run</Card.Title>
			<p class="muted eval-name">{prior?.file}</p>
			{#if comparison.warning}
				<p class="warning">
					{comparison.warning} No like-for-like comparison.
				</p>
				{#if comparison.changes.length}
					<details class="eval-details">
						<summary>
							Case and check differences ({comparison.changes.length})
						</summary>
						{#each comparison.changes as change, i (i)}
							<p class="eval-name">{change}</p>
						{/each}
					</details>
				{/if}
			{:else}
				{#each comparison.outcomes as change, i (i)}
					<p class="eval-name">
						<strong
							class={change.to < change.from ? 'danger' : 'success'}
						>
							{change.to < change.from ? 'Regression' : 'Improvement'}
						</strong>
						· {change.name} · {change.model}: {change.from} →
						{change.to} of {change.attempts} passed
					</p>
				{:else}
					<p>No change in passes per case for matching models.</p>
				{/each}
			{/if}
			{#if comparison.unmatched.length}
				<p class="muted eval-name">
					Not in both runs: {comparison.unmatched.join(', ')}
				</p>
			{/if}
		</Card.Root>
	{/if}
	<Card.Root>
		<Card.Title>Models and strategies</Card.Title>
		{@render results(prior ? [prior, run] : [run], false)}
		<small class="muted">
			Cost per pass includes failed attempts. A dash means no passes
			or incomplete pricing.
		</small>
	</Card.Root>
	{#if reports.length > 1}
		<Card.Root>
			<details class="eval-details">
				<summary>
					Run history · pass rates and costs ({reports.length})
				</summary>
				{@render results(reports, true)}
			</details>
		</Card.Root>
	{/if}
	{#key run.file}<EvalCases {cases} />{/key}
{/if}
