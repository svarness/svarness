<script lang="ts">
	import type {
		ExtensionFeed,
		ExtensionFeedRow,
	} from '@svarness/domain/harness-api';
	import {
		clip_line,
		disclosure_marker,
		picker_start,
		shortcuts,
		step_picker,
	} from '@svarness/presentation';
	import { get_primitives } from '@svarness/ui';
	import ListRow from '@svarness/ui/list-row.svelte';
	import { onMount } from 'svelte';
	import * as v from 'valibot';
	import { use_dimensions } from '../dimensions.ts';
	import SidePanel from '../primitives/side-panel.svelte';
	import type { PanelProps } from './extension.ts';

	let {
		spec,
		theme,
		answer,
	}: {
		spec: ExtensionFeed;
		answer: (id?: string) => void;
	} & PanelProps = $props();

	const { Box, Text, on_key, text_width } = get_primitives();
	const dimensions = use_dimensions();

	const schema = v.array(
		v.object({
			id: v.string(),
			label: v.string(),
			detail: v.string(),
		}),
	);

	let rows = $state.raw<readonly ExtensionFeedRow[]>([]);
	let selected = $state<string>();
	let expanded = $state(false);
	let dismissed = false;
	let error = $state('');

	const index = $derived(
		Math.max(
			0,
			rows.findIndex((row) => row.id === selected),
		),
	);

	const current = $derived(rows[index]);
	const action = $derived(spec.selectable ? 'choose' : 'expand');
	let header_height = $state(0);

	const count = $derived(
		Math.max(1, dimensions.height - 7 - header_height),
	);

	const start = $derived(picker_start(index, count));

	onMount(() => {
		let active = true;

		try {
			const stop = spec.subscribe((next) => {
				if (!active) return;

				if (next === undefined) return answer();
				const parsed = v.safeParse(schema, next);

				if (!parsed.success) {
					error = 'Invalid feed data';

					return;
				}

				if (spec.selectable) selected = current?.id;
				error = '';
				rows = parsed.output;

				if (
					selected !== undefined &&
					!rows.some((row) => row.id === selected)
				) {
					selected = undefined;
					expanded = false;
				}
			});

			return () => {
				active = false;

				try {
					stop();
				} catch (cause) {
					console.error(cause);
				}
			};
		} catch (cause) {
			error = String(cause);
		}
	});

	function move(delta: number) {
		const next = step_picker(
			index,
			delta > 0 ? 1 : -1,
			rows.length,
			Math.abs(delta),
		);

		selected = next > 0 ? rows[next]?.id : undefined;
	}

	function activate(row: ExtensionFeedRow) {
		if (dismissed) return;

		if (spec.selectable) return answer(row.id);
		selected = row.id;
		expanded = !expanded;
	}

	on_key((key) => {
		if (error) return false;

		if (key.name === 'return' && current) activate(current);
		else if (expanded) return false;
		else if (key.name === 'up') move(-1);
		else if (key.name === 'down') move(1);
		else if (key.name === 'home') selected = undefined;
		else return false;

		return true;
	});
</script>

<SidePanel
	{theme}
	title={spec.title}
	onclose={answer}
	onmove={expanded ? undefined : move}
	onback={() => {
		if (!expanded) {
			dismissed = true;
			return false;
		}
		expanded = false;
		return true;
	}}
	footer={
		expanded
			? shortcuts(['↑↓', 'scroll'], ['Esc', 'back'])
			: (spec.footer ??
				shortcuts(
					['↑↓', 'move'],
					['Enter', action],
					['Esc', 'close'],
				))
	}
>
	{#snippet children(width)}
		{#if spec.text || spec.detail || spec.error}
			<Box
				flexShrink={0}
				on_height={(height) => (header_height = height)}
			>
				{#if spec.text}
					<Text pre wrap fg={theme.text} content={spec.text} />
				{/if}
				{#if spec.detail}
					<Text pre wrap fg={theme.muted} content={spec.detail} />
				{/if}
				{#if spec.error}
					<Text wrap fg={theme.danger} content={spec.error} />
				{/if}
			</Box>
		{/if}
		{#if error}
			<Text fg={theme.danger} wrap content={error} />
		{:else if expanded && current}
			<Text
				fg={theme.accent}
				wrap
				onclick={() => activate(current)}
				content={disclosure_marker(true) + current.label}
			/>
			<Text fg={theme.text} pre wrap content={current.detail} />
		{:else}
			{#each rows.slice(start, start + count) as row, i (row)}
				{const active = $derived(start + i === index)}
				<ListRow
					{active}
					{theme}
					onclick={() => activate(row)}
					content={clip_line(
						(spec.selectable ? '' : disclosure_marker(false)) +
							row.label,
						width - 2,
						text_width,
					)}
				/>
			{:else}
				<Text
					fg={theme.muted}
					wrap
					content={spec.empty ?? 'No entries'}
				/>
			{/each}
		{/if}
	{/snippet}
</SidePanel>
