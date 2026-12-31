<script lang="ts">
	import type { Choice } from '@svarness/app/commands/commands';
	import {
		check_box,
		matching_options,
		picker_footer,
		picker_rows,
		picker_start,
		step_picker,
		type Theme,
	} from '@svarness/presentation';
	import { onKeyPress } from 'opentui-svelte';
	import { untrack } from 'svelte';
	import { use_dimensions } from '../dimensions.ts';
	import { Input, Span, Text } from '../primitives/index.ts';
	import Hints from '../ui/key-hints.svelte';
	import ListRow from '../ui/list-row.svelte';
	import PickerFrame from '../ui/picker-frame.svelte';
	import { opening_rows } from '../ui/reveal-rows.svelte.ts';

	let {
		title,
		options,
		query,
		theme,
		onchoose,
		onclose,
		oncomplete,
		onfilter,
		initial_filter = '',
		selected_id,
		checked,
		ontoggle,
		placeholder = 'Type to filter…',
		empty = 'No matches',
	}: {
		title: string;
		options: readonly Choice[];
		query?: string;
		theme: Theme;
		onchoose: (option: Choice) => void;
		onclose: () => void;
		oncomplete?: (option: Choice) => void;
		onfilter?: (filter: string) => void;
		initial_filter?: string;
		selected_id?: string;
		checked?: ReadonlyMap<string, boolean>;
		ontoggle?: (option: Choice) => void;
		placeholder?: string;
		empty?: string;
	} = $props();

	const dimensions = use_dimensions();
	let filter = $state(untrack(() => initial_filter));

	let matches = $derived(
		onfilter ? options : matching_options(options, query ?? filter),
	);

	let index = $derived.by(() => {
		if (!matches.length) return -1;

		if (!selected_id) return 0;

		return Math.max(
			0,
			matches.findIndex((option) => option.id === selected_id),
		);
	});

	let can_complete = $derived(
		!!oncomplete ||
			(query === undefined &&
				!onfilter &&
				options.some((option) => option.label.startsWith('/'))),
	);

	const toggle = $derived(filter ? undefined : ontoggle);

	let rows = $derived(picker_rows(dimensions.height));

	let start = $derived(picker_start(index, rows));

	let footer_legend = $derived(
		options.find((option) => option.marker)?.legend,
	);

	let page = $derived(matches.slice(start, start + rows));

	let selected = $derived(index - start);

	const reveal = opening_rows(
		() => query === '/' && selected === 0,
		() => page.length,
	);

	let visible = $derived(page.slice(0, reveal()));

	let grouped = $derived(
		new Set(options.map((option) => option.group).filter(Boolean))
			.size > 1,
	);

	onKeyPress((key) => {
		if (key.defaultPrevented || key.ctrl || key.meta || key.shift)
			return;

		if (key.name === 'escape') onclose();
		else if (key.name === 'up' || key.name === 'down') {
			if (matches.length)
				index = step_picker(
					index,
					key.name === 'down' ? 1 : -1,
					matches.length,
				);
		} else if (key.name === 'tab' && can_complete) {
			const option = matches[index];

			if (option && oncomplete) oncomplete(option);
			else if (option && query === undefined) filter = option.label;
		} else if (key.name === 'space' && toggle) {
			if (matches[index]) toggle(matches[index]);
		} else if (key.name === 'return' || key.name === 'kpenter') {
			if (matches[index]) onchoose(matches[index]);
		} else return;
		key.preventDefault();
	});
</script>

<PickerFrame compact {theme} {title}>
	{#if query === undefined}
		<Input
			focused
			value={filter}
			{placeholder}
			oninput={(value) => {
				filter = value;
				onfilter?.(value);
			}}
			fg={theme.text}
			bg={theme.surface}
		/>
	{/if}
	{#each visible as option, i (option.id)}
		{#if grouped && (i === 0 || option.group !== page[i - 1].group)}
			<Text fg={theme.muted} content={option.group ?? ''} />
		{/if}
		<ListRow
			active={i === selected}
			{theme}
			onclick={() => onchoose(option)}
		>
			{(grouped ? '  ' : '') +
				check_box(checked?.get(option.id)) +
				option.label}{option.marker
				? ' ' + option.marker
				: ''}{option.description ? '  ' + option.description : ''}{#if
				option.hint
			}
				<Span fg={theme.muted}>
					{' ' + option.hint}
				</Span>
			{/if}
		</ListRow>
	{:else}
		<Text fg={theme.warning} content={empty} />
	{/each}
	<Hints
		{theme}
		hints={picker_footer({
			toggle: !!toggle,
			complete: can_complete,
			legend: footer_legend,
		})}
		onclick={onclose}
	/>
</PickerFrame>
