<script lang="ts">
	import {
		picker_start,
		shortcuts,
		step_picker,
		type Theme,
	} from '@svarness/presentation';
	import Hints from '@svarness/ui/key-hints.svelte';
	import ListRow from '@svarness/ui/list-row.svelte';
	import PickerFrame from '@svarness/ui/picker-frame.svelte';
	import { onKeyPress } from 'opentui-svelte';
	import { onDestroy } from 'svelte';
	import { use_dimensions } from './dimensions.ts';
	import Text from './primitives/text.svelte';

	let {
		theme,
		palettes,
		onpreview,
		onpick,
		onclose,
	}: {
		theme: Theme;
		palettes: readonly Theme[];
		onpreview: (name: string | undefined) => void;
		onpick: (name: string) => void;
		onclose: () => void;
	} = $props();

	const dimensions = use_dimensions();

	let selected = $derived(
		palettes.findIndex((option) => option.name === theme.name),
	);

	const count = $derived(Math.max(1, dimensions.height - 6));
	const start = $derived(picker_start(selected, count));

	onDestroy(() => onpreview(undefined));

	function keep(option: Theme) {
		onpick(option.name);
		onclose();
	}

	function move(direction: 1 | -1, steps: number) {
		selected = step_picker(
			selected,
			direction,
			palettes.length,
			steps,
		);
		onpreview(palettes[selected].name);
	}

	onKeyPress((key) => {
		if (key.defaultPrevented || key.ctrl || key.meta) return;

		if (key.name === 'up' || key.name === 'down')
			move(key.name === 'down' ? 1 : -1, key.shift ? 5 : 1);
		else if (key.shift) return;
		else if (key.name === 'j' || key.name === 'k')
			move(key.name === 'j' ? 1 : -1, 1);
		else if (key.name === 'escape') onclose();
		else if (key.name === 'return' || key.name === 'kpenter')
			keep(palettes[selected]);
		else return;
		key.preventDefault();
	});
</script>

<PickerFrame compact {theme} title="Theme">
	<Hints
		{theme}
		hints={shortcuts(
			['↑/↓', 'try a theme'],
			['Enter', 'or click keeps it'],
		)}
	/>
	{#each
		palettes.slice(start, start + count) as option, i (option.name)
	}
		{const active = $derived(start + i === selected)}
		<ListRow
			{active}
			{theme}
			content={option.name}
			onclick={() => keep(option)}
		/>
	{/each}
	<Text fg={theme.muted} content="[Esc Cancel]" onclick={onclose} />
</PickerFrame>
