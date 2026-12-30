<script lang="ts">
	import type { AppServices } from '@svarness/app/services';
	import { clip_label } from '@svarness/app/status';
	import { TraceList } from '@svarness/app/trace-list.svelte';
	import type { Conversation } from '@svarness/core';
	import {
		no_failed_spans_text,
		no_trace_matches,
		shortcuts,
		trace_empty_text,
		trace_live_text,
		trace_search_text,
		trace_title_text,
		trace_unavailable_text,
		type Theme,
	} from '@svarness/presentation';
	import { get_primitives } from '@svarness/ui';
	import Hints from '@svarness/ui/key-hints.svelte';
	import { use_dimensions } from '../dimensions.ts';
	import SidePanel from '../primitives/side-panel.svelte';
	import Detail from './detail.svelte';
	import RunHeading from './run-heading.svelte';
	import Waterfall from './waterfall.svelte';

	let {
		services,
		theme,
		phase,
		onclose,
		pinned = $bindable(false),
	}: {
		services?: AppServices;
		theme: Theme;
		phase: Conversation['phase'];
		onclose: () => void;
		pinned?: boolean;
	} = $props();

	const dimensions = use_dimensions();
	const { Text, Box, Span, Input, on_key } = get_primitives();
	const list = new TraceList(() => services);
	const view = list.explorer;
	const trace = $derived(list.trace);
	const status = $derived(list.frozen ? 'Paused' : trace_live_text);
	const short = $derived(dimensions.height < 16);

	const capacity = $derived(
		Math.max(1, dimensions.height - (short ? 7 : 11)),
	);

	const visible = $derived(list.window(capacity));

	const empty = $derived.by(() => {
		if (!trace) return trace_unavailable_text;

		if (!trace.prompts.length) return trace_empty_text;

		if (view.failures && !trace.failures) return no_failed_spans_text;

		return no_trace_matches;
	});

	function pin() {
		pinned = !pinned;
		onclose();
	}

	on_key((key) => {
		const { name } = list.mode;

		if (name === 'inspect' || name === 'search' || key.alt)
			return false;

		if (key.ctrl && key.name === 'p') {
			pin();

			return true;
		}

		if (key.ctrl || key.name === 'escape') return false;

		if (key.text === '?')
			list.show(name === 'help' ? 'browse' : 'help');
		else if (name === 'browse')
			return list.key(key.text ?? key.name, capacity);

		return true;
	});
</script>

{#if list.mode.name === 'inspect'}
	<Detail
		{theme}
		{services}
		id={list.mode.span}
		span={list.current?.span}
		onclose={() => list.show('browse')}
	/>
{:else}
	<SidePanel
		{theme}
		{onclose}
		title={`${trace_title_text}: ${status}`}
		onmove={list.move}
		onback={list.back}
	>
		{#snippet children(width)}
			{#if list.mode.name === 'help'}
				<Text fg={theme.accent} bold content="Trace controls" />
				<Text
					fg={theme.text}
					pre
					wrap
					content={`↑↓ / PgUp PgDn   Move\n← →  Parent / open run\nEnter  Toggle run or inspect\na  Collapse / expand all\nEnd  Follow latest\ns  Time / duration / cost\nt  All / request / tool / check\n/  ${trace_search_text}\nf  Failures only   n  Next failure\np  Pause / resume\nCtrl+P  Pin / unpin\nEsc  Back`}
				/>
			{:else}
				{#if !short && trace}
					<Text pre fg={theme.muted}>
						<Span fg={theme.accent} bold>{phase}</Span><Span>
							{`  │  ${trace.prompts.length} ${trace.prompts.length === 1 ? 'prompt' : 'prompts'}  `}
						</Span><Span
							fg={trace.failures ? theme.danger : theme.success}
						>
							{trace.failures} failed
						</Span><Span>{trace.capped ? ' • capped' : ''}</Span>
					</Text>
				{/if}
				<Box flexDirection="row" gap={2}>
					<Text
						fg={theme.accent}
						onclick={() => list.key('s', capacity)}
						content={`s ${view.order}`}
					/>
					<Text
						fg={theme.accent}
						onclick={() => list.key('t', capacity)}
						content={`t ${view.kind}`}
					/>
					<Text
						fg={view.failures ? theme.danger : theme.muted}
						onclick={() => list.key('f', capacity)}
						content={view.failures ? 'f all' : 'f failures'}
					/>
				</Box>
				{#if list.mode.name === 'search'}
					<Input
						focused
						value={view.query}
						placeholder={trace_search_text}
						fg={theme.text}
						bg={theme.background}
						placeholder_color={theme.muted}
						cursor_color={theme.accent}
						oninput={(value) => (view.query = value)}
						onsubmit={() => list.show('browse')}
					/>
				{:else if view.query}
					<Text
						fg={theme.accent}
						onclick={() => list.show('search')}
						content={clip_label(`/ ${view.query}   Esc clear`, width)}
					/>
				{:else if !short}
					<Box flexDirection="row" gap={2}>
						<Text
							fg={theme.muted}
							onclick={() => list.show('search')}
							content="/ search"
						/>
						<Text
							fg={theme.muted}
							onclick={() => list.key('a', capacity)}
							content={
								list.rows.some((row) => row.open)
									? 'a fold all'
									: 'a open all'
							}
						/>
						<Text
							fg={theme.muted}
							onclick={() => list.key('n', capacity)}
							content="n next ✗"
						/>
					</Box>
				{/if}
				{#if !short}
					<Text fg={theme.border} content={'─'.repeat(width)} />
				{/if}
				<Box flexGrow={1}>
					{#each visible as row (row.key)}
						{const active = $derived(row === list.current)}
						{const onclick = () => list.activate(row)}
						{#if row.span}
							<Waterfall
								{theme}
								{width}
								{active}
								{onclick}
								span={row.span}
								from={row.prompt.from}
								to={row.prompt.to}
								last={row.span === row.run.spans.at(-1)}
								cost={view.order === 'cost'}
							/>
						{:else}
							<RunHeading
								{theme}
								{width}
								{active}
								{onclick}
								prompt={row.prompt}
								run={row.run}
								open={row.open}
							/>
						{/if}
					{:else}
						<Text fg={theme.muted} wrap content={empty} />
					{/each}
				</Box>
				{#if !short}
					<Hints
						{theme}
						{width}
						hints={shortcuts(
							['↑↓', 'move'],
							['Enter', 'open'],
							['Esc', 'back'],
						)}
					/>
				{/if}
				<Box flexDirection="row" gap={2}>
					<Text
						fg={theme.accent}
						onclick={pin}
						content={pinned ? 'Ctrl+P unpin' : 'Ctrl+P pin'}
					/>
					<Text
						fg={theme.muted}
						onclick={() => list.key('p', capacity)}
						content={list.frozen ? 'p resume' : 'p pause'}
					/>
					<Text
						fg={theme.muted}
						onclick={() => list.show('help')}
						content="? keys"
					/>
				</Box>
			{/if}
		{/snippet}
	</SidePanel>
{/if}
