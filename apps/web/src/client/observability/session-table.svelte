<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.ts';
	import * as NativeSelect from '#lib/components/ui/native-select/index.ts';
	import * as Table from '#lib/components/ui/table/index.ts';
	import type {
		ObservabilityRangeName,
		ObservabilitySession,
	} from '@svarness/domain';
	import {
		ago,
		compact,
		duration_text,
		money,
		no_sessions_text,
		observability_hash,
		trace_hash,
	} from '@svarness/presentation';
	import Tooltips from '../primitives/tooltips.svelte';
	import { project_label } from './report.ts';

	let {
		sessions,
		range,
		recent = false,
	}: {
		sessions: readonly ObservabilitySession[];
		range: ObservabilityRangeName;
		recent?: boolean;
	} = $props();

	const orders = {
		last_at: 'Most recent',
		turns: 'Most turns',
		tool_errors: 'Most direct tool errors',
		cost_usd: 'Highest cost',
	};

	let order = $state<keyof typeof orders>('last_at');

	const sorted = $derived(
		sessions.toSorted((a, b) => b[order] - a[order]),
	);

	const cost = $derived(
		sessions.reduce((sum, s) => sum + s.cost_usd, 0),
	);

	const headings = $derived([
		'Session',
		'Turns',
		'Errors / calls',
		'Tokens',
		'Cost',
		...(recent ? [] : ['Elapsed']),
		'Last active',
	]);
</script>

{#if !recent}
	<Card.Header>
		<Card.Title>Sessions</Card.Title>
		<span class="muted">{sessions.length} shown</span>
		<span class="muted">{money(cost)}</span>
		<NativeSelect.Root aria-label="Sort sessions" bind:value={order}>
			{#each Object.entries(orders) as [value, label] (value)}
				<NativeSelect.Option {value}>{label}</NativeSelect.Option>
			{/each}
		</NativeSelect.Root>
	</Card.Header>
{/if}
{#if sessions.length}
	<Tooltips>
		{#snippet children(Trigger)}
			<Table.Root
				aria-label={recent ? 'Recent sessions' : 'Sessions'}
			>
				<Table.Header>
					<Table.Row>
						{#each headings as heading, i (heading)}
							<Table.Head class={i > 0 ? 'text-right' : undefined}>
								{heading}
							</Table.Head>
						{/each}
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each sorted as s (`${s.workspace}:${s.session_id}`)}
						<Table.Row>
							<Table.Cell>
								<Trigger payload={s.session_id}>
									{#snippet child({ props })}
										<a
											{...props}
											href={trace_hash({ session: s.session_id })}
										>
											{s.title ?? s.session_id.slice(0, 8)}
										</a>
									{/snippet}
								</Trigger>
								<Trigger payload={s.workspace}>
									{#snippet child({ props })}
										<a
											{...props}
											class="project"
											href={observability_hash({
												view: 'sessions',
												range,
												workspace: s.workspace,
											})}
										>
											{project_label(s.workspace)}{s.model
												? ' · ' + s.model
												: ''}
										</a>
									{/snippet}
								</Trigger>
							</Table.Cell>
							<Table.Cell class="text-right">{s.turns}</Table.Cell>
							<Table.Cell class="text-right">
								<span class={{ danger: s.tool_errors > 0 }}>
									{s.tool_errors} / {s.tool_calls} direct
								</span>
								{#if s.nested_tool_calls}
									<br /><span
										class={{ danger: s.nested_tool_errors > 0 }}
									>
										{s.nested_tool_errors} /
										{s.nested_tool_calls} nested
									</span>
								{/if}
							</Table.Cell>
							<Table.Cell class="text-right">
								{compact(s.input_tokens + s.output_tokens)}
							</Table.Cell>
							<Table.Cell class="text-right">
								{money(s.cost_usd)}
							</Table.Cell>
							{#if !recent}
								<Table.Cell class="text-right">
									{duration_text(s.last_at - s.first_at)}
								</Table.Cell>
							{/if}
							<Trigger payload={new Date(s.last_at).toLocaleString()}>
								{#snippet child({ props })}
									<Table.Cell {...props} class="text-right">
										{ago(s.last_at, Date.now())}
									</Table.Cell>
								{/snippet}
							</Trigger>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/snippet}
	</Tooltips>
{:else}
	<p class="muted">{no_sessions_text}</p>
{/if}
