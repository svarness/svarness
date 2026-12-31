<script lang="ts">
	import type { Turn } from '@svarness/domain';
	import {
		clip_line,
		picker_rows,
		picker_start,
		rewind_actions,
		shortcuts,
		step_picker,
		type RewindChoice,
		type Theme,
	} from '@svarness/presentation';
	import { use_dimensions } from './dimensions.ts';
	import {
		Box,
		on_key,
		Span,
		Text,
		text_width,
	} from './primitives/index.ts';
	import Hints from './ui/key-hints.svelte';
	import ListRow from './ui/list-row.svelte';
	import PickerFrame from './ui/picker-frame.svelte';

	let {
		turns,
		theme,
		onchoose,
		onclose,
	}: {
		turns: readonly Turn[];
		theme: Theme;
		onchoose: (turn_index: number, action: RewindChoice) => void;
		onclose: () => void;
	} = $props();

	const dimensions = use_dimensions();
	const rows = $derived(picker_rows(dimensions.height));
	const ordered = $derived(turns.toReversed());
	let selected = $state(0);

	const start = $derived(picker_start(selected, rows));
	const turn_width = 34;
	const files_width = 24;

	const pad = (text: string, width: number) =>
		text + ' '.repeat(Math.max(0, width - text_width(text)));

	const files_of = (turn: Turn) =>
		turn.files.length
			? clip_line(turn.files.join(', '), files_width, text_width)
			: '';

	function choose(action: RewindChoice) {
		const turn = ordered[selected];

		if (turn) onchoose(turn.index, action);
	}

	on_key((key) => {
		if (key.ctrl || key.alt || key.shift) return false;

		if (key.name === 'escape') onclose();
		else if (key.name === 'up' || key.name === 'down') {
			if (ordered.length)
				selected = step_picker(
					selected,
					key.name === 'down' ? 1 : -1,
					ordered.length,
				);
		} else if (key.name === 'return') choose('files');
		else if (key.name === 'c') choose('conversation');
		else if (key.name === 'b') choose('branch');
		else return false;

		return true;
	});
</script>

<PickerFrame title="Rewind" {theme}>
	{#each ordered.slice(start, start + rows) as turn, i (turn.index)}
		{const active = $derived(start + i === selected)}
		<ListRow {active} {theme} onclick={() => (selected = start + i)}>
			{pad(String(turn.index + 1), 3) +
				pad(
					clip_line(turn.user_text, turn_width, text_width),
					turn_width + 1,
				)}<Span fg={theme.muted}>
				{files_of(turn) ||
					(turn.changes_applied ? '' : 'no file changes')}
			</Span>
		</ListRow>
	{:else}
		<Text fg={theme.warning} content="No turns to rewind to." />
	{/each}
	<Box marginTop={1}>
		<Text fg={theme.muted} content="Rewind to the selected turn:" />
	</Box>
	{#each rewind_actions as { key, label, action } (action)}
		<Text pre fg={theme.text} onclick={() => choose(action)}>
			<Span fg={theme.accent}>{pad(key, 6)}</Span>{label}
		</Text>
	{/each}
	<Hints
		{theme}
		onclick={onclose}
		hints={shortcuts(['↑/↓', 'select'], ['Esc', 'cancel'])}
	/>
</PickerFrame>
