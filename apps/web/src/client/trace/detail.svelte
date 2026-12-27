<script lang="ts">
	import type { TraceSpanDetail } from '@svarness/domain';
	import {
		clock_text,
		compact,
		money,
		output_language,
		span_output_cut_text,
		span_time_text,
		span_unfinished_text,
	} from '@svarness/presentation';
	import HighlightedCode from '../highlighted-code.svelte';
	import LogText from '../log-text.svelte';
	import SpanEvents from '../primitives/span-events.svelte';
	import Tokens from '../primitives/tokens.svelte';

	let { span }: { span: TraceSpanDetail } = $props();

	const language = $derived(
		output_language(span.name, span.arguments),
	);

	const kind_text = {
		tool: 'tool call',
		request: 'model request',
		check: 'check command',
	};
</script>

<article class="trace-detail" aria-label="Span {span.name}">
	<h2 class={{ danger: span.failed }}>
		{span.failed ? '✗ ' : ''}{span.name}
		<span class="muted">{kind_text[span.kind]}</span>
	</h2>
	<dl class="totals">
		<div>
			<dt>Started</dt>
			<dd>{clock_text(span.started_at)}</dd>
		</div>
		<div>
			<dt>Time</dt>
			<dd>{span_time_text(span.duration_ms)}</dd>
		</div>
		{#if span.exit_code !== null}
			<div>
				<dt>Exit code</dt>
				<dd class={{ danger: span.exit_code !== 0 }}>
					{span.exit_code}
				</dd>
			</div>
		{/if}
		{#each
			[
				[
					'Requested model',
					[span.provider, span.model].filter(Boolean).join(' › '),
				],
				['Responding model', span.response_model],
			] as [label, value] (label)
		}
			{#if value}
				<div>
					<dt>{label}</dt>
					<dd>{value}</dd>
				</div>
			{/if}
		{/each}
		{#if span.stop_reason}
			<div>
				<dt>Stopped</dt>
				<dd>{span.stop_reason}</dd>
			</div>
		{/if}
		{#if span.input_tokens !== null}
			<div>
				<dt>Tokens</dt>
				<dd class="trace-stats">
					<Tokens
						input={span.input_tokens}
						output={span.output_tokens ?? 0}
					/>
					<span>
						{compact(span.cache_read_tokens ?? 0)} cache read
					</span>
				</dd>
			</div>
		{/if}
		{#if span.cost_usd !== null}
			<div>
				<dt>Cost</dt>
				<dd>{span.cost_usd ? money(span.cost_usd) : '–'}</dd>
			</div>
		{/if}
	</dl>
	{#if span.ended_at === null}
		<p class="muted">{span_unfinished_text}</p>
	{/if}
	{#if span.error_text}
		<h3>Error</h3>
		<pre class="trace-text danger"><LogText
				text={span.error_text}
			/></pre>
	{/if}
	{#if span.arguments}
		<h3>{span.kind === 'check' ? 'Command' : 'Arguments'}</h3>
		<pre class="trace-text"><HighlightedCode
				code={span.arguments}
				language={span.kind === 'check' ? undefined : 'json'}
			/></pre>
	{/if}
	{#if span.output !== null && span.output !== span.error_text}
		<h3>Output</h3>
		<pre class="trace-text">{#if language}<HighlightedCode
					code={span.output}
					{language}
				/>{:else}<LogText text={span.output} />{/if}</pre>
	{/if}
	<SpanEvents {span} />
	{#if span.truncated}
		<p class="muted">{span_output_cut_text}</p>
	{/if}
</article>
