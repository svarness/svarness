<script lang="ts" generics="T extends PickerOption">
	import type { PickerOption } from '@svarness/domain';
	import {
		check_box,
		type KeyHints,
		type ThemeColors,
	} from '@svarness/presentation';
	import Hints from '../key-hints.svelte';
	import ListRow from '../list-row.svelte';
	import { get_primitives } from '../primitives.ts';
	import { opening_rows } from '../reveal-rows.svelte.ts';

	let {
		options,
		animate_open = false,
		selected,
		theme,
		checked,
		grouped = false,
		empty = 'No matches',
		footer,
		onchoose,
		onclose,
	}: {
		options: readonly T[];
		animate_open?: boolean;
		selected: number;
		theme: ThemeColors;
		checked?: ReadonlyMap<string, boolean>;
		grouped?: boolean;
		empty?: string;
		footer?: KeyHints;
		onchoose: (option: T) => void;
		onclose?: () => void;
	} = $props();

	const { Text, Span } = get_primitives();

	const count = opening_rows(
		() => animate_open && selected === 0,
		() => options.length,
	);

	const visible = $derived(options.slice(0, count()));
</script>

{#each visible as option, i (option.id)}
	{#if grouped && (i === 0 || option.group !== options[i - 1].group)}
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
{#if footer}
	<Hints {theme} hints={footer} onclick={onclose} />
{/if}
