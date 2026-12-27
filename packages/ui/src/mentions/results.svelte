<script lang="ts">
	import {
		clip_segments,
		code_lines,
		mention_index,
		mention_line,
		mention_results,
		path_language,
		picker_rows,
		picker_start,
		recent_mentions,
		shortcuts,
		step_picker,
		type CodeColors,
		type Mention,
		type MentionListing,
		type MentionMessage,
		type MentionSource,
		type MentionTarget,
	} from '@svarness/presentation';
	import { getAbortSignal } from 'svelte';
	import Hints from '../key-hints.svelte';
	import ListRow from '../list-row.svelte';
	import { get_primitives } from '../primitives.ts';
	import {
		opening_rows,
		reveal_rows,
	} from '../reveal-rows.svelte.ts';
	import StyledText from '../styled-text.svelte';

	let {
		files,
		targets,
		onaddress,
		mention,
		messages,
		source,
		dimensions,
		theme,
		onchoose,
	}: {
		files: MentionListing;
		targets: readonly MentionTarget[];
		onaddress: (target: MentionTarget) => void;
		mention: Mention;
		messages: readonly MentionMessage[];
		source: MentionSource;
		dimensions: { width: number; height: number };
		theme: CodeColors;
		onchoose: (path: string, browse: boolean) => void;
	} = $props();

	const { Box, Text, Span, Image, text_width } = get_primitives();
	const index = $derived(mention_index(files.entries));

	const directory = $derived(mention.directory);
	const recent = $derived(directory ? [] : recent_mentions(messages));

	const rows = $derived(
		mention_results(index, mention.query, recent, targets),
	);

	const limit = $derived(picker_rows(dimensions.height));

	let selected = $derived(rows.length ? 0 : -1);
	const current = $derived(rows[selected]);
	const width = $derived(Math.max(12, dimensions.width - 9));
	const wide = $derived(width >= 96);

	let requested = $state.raw<typeof current>();
	const showing = $derived(!!current && requested === current);

	const count = $derived(
		showing && !wide ? Math.ceil(limit / 2) : limit,
	);

	const start = $derived(picker_start(selected, count));

	const opening = opening_rows(
		() => !directory && !mention.query && selected === 0 && !showing,
		() => Math.min(count, rows.length),
	);

	const room = $derived(
		wide && showing ? Math.floor(width / 2) : width,
	);

	const preview_rows = $derived(wide ? limit : Math.floor(limit / 2));

	const visible = reveal_rows(
		() => showing,
		() => preview_rows,
	);

	const excerpt = $derived(
		showing && requested
			? source.read_file(directory + requested.path, getAbortSignal())
			: undefined,
	);

	export function move(step: 1 | -1) {
		requested = undefined;
		selected = step_picker(selected, step, rows.length);
	}

	function pick(entry: typeof current, tab: boolean) {
		if (entry.target) onaddress(entry.target);
		else onchoose(entry.path, tab && entry.folder);
	}

	export function choose(tab: boolean) {
		if (current) pick(current, tab);
	}

	export function preview() {
		if (current && !current.folder && !current.target)
			requested = showing ? undefined : current;
	}

	function preview_lines(body: string) {
		const sample = body
			.slice(0, 4096)
			.split(/\r?\n/, preview_rows)
			.join('\n')
			.replaceAll('\t', '  ');

		return code_lines(sample, path_language(current.path));
	}

	function run_color(
		run: ReturnType<typeof line>[number],
		active: boolean,
	) {
		if ('hit' in run && run.hit) return theme.accent;

		if ('muted' in run && run.muted) return theme.muted;

		return active ? theme.accent : theme.text;
	}

	function line(entry: typeof current) {
		return clip_segments(
			mention_line(entry, mention.query),
			room - 3,
			text_width,
		);
	}
</script>

<Box flexDirection={wide ? 'row' : 'column'}>
	<Box
		width={wide && showing ? '50%' : '100%'}
		height={showing ? count : undefined}
	>
		{#each rows.slice(start, start + opening()) as entry, i (entry)}
			{const active = $derived(i + start === selected)}
			<ListRow {active} {theme} onclick={() => pick(entry, false)}>
				{#each line(entry) as run, j (j)}
					<Span
						fg={run_color(run, active)}
						bold={active || ('hit' in run && run.hit)}
					>
						{run.text}
					</Span>
				{/each}
			</ListRow>
		{:else}
			<Text fg={theme.warning} content="No matches" />
		{/each}
	</Box>
	{#if excerpt}
		<Box width={wide ? '50%' : '100%'} height={preview_rows}>
			{#await excerpt}
				<Text fg={theme.muted} content="Loading…" />
			{:then body}
				{#if typeof body === 'string'}
					{#each
						preview_lines(body).slice(0, visible()) as row, i (i)
					}
						<StyledText {theme} segments={row} width={room - 1} />
					{/each}
				{:else}
					<Image
						source={body}
						alt={directory + current.path}
						width={room - 1}
						maxHeight={preview_rows}
						area="files"
					/>
				{/if}
			{:catch}
				<Text fg={theme.warning} content="Preview unavailable" />
			{/await}
		</Box>
	{/if}
</Box>
<Hints
	{theme}
	hints={shortcuts(
		files.omitted && ['', 'Truncated'],
		!!current && ['', selected + 1 + '/' + rows.length],
		!!current && ['↑↓', 'move'],
		!!current &&
			!current.target &&
			(current.folder ? ['Tab', 'open'] : ['^G', 'preview']),
		!!current && ['Enter', current.target ? 'address' : 'insert'],
		['Esc', 'close'],
	)}
/>
