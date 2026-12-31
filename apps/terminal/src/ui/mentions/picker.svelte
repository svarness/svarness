<script lang="ts">
	import {
		clip_line,
		type CodeColors,
		type Keystroke,
		type Mention,
		type MentionListing,
		type MentionMessage,
		type MentionProvider,
		type MentionSource,
		type MentionTarget,
	} from '@svarness/presentation';
	import { getAbortSignal } from 'svelte';
	import {
		on_key,
		Text,
		text_width,
	} from '../../primitives/index.ts';
	import PickerFrame from '../picker-frame.svelte';
	import MentionResults from './results.svelte';

	let {
		mention,
		messages,
		source,
		dimensions,
		theme,
		onchoose,
		onaddress,
		provider,
		onclose,
	}: {
		mention: Mention;
		messages: readonly MentionMessage[];
		source: MentionSource;
		dimensions: { width: number; height: number };
		theme: CodeColors;
		onchoose: (path: string, browse: boolean) => void;
		onaddress: (target: MentionTarget) => void;
		provider?: MentionProvider;
		onclose: () => void;
	} = $props();

	const directory = $derived(mention.directory);

	const scoped = $derived(!!mention.scoped);
	const recipients = $derived(!directory && provider);

	const title = $derived.by(() => {
		if (recipients)
			return scoped ? recipients.scoped_title : recipients.title;

		return 'Workspace files' + (directory ? ' › ' + directory : '');
	});

	const listing = $derived(
		scoped
			? undefined
			: source
					.list_files(directory || '.', getAbortSignal())
					.catch(() => undefined),
	);

	const addresses = $derived(
		recipients
			? recipients.targets(scoped, getAbortSignal()).catch(() => [])
			: [],
	);

	let results = $state<MentionResults>();

	function key(press: Keystroke) {
		if (press.shift || press.alt) return false;

		if (press.ctrl) {
			if (press.name !== 'g') return false;
			results?.preview();
		} else if (press.name === 'escape') onclose();
		else if (press.name === 'up' || press.name === 'down')
			results?.move(press.name === 'up' ? -1 : 1);
		else if (press.name === 'return' || press.name === 'tab')
			results?.choose(press.name === 'tab');
		else return false;

		return true;
	}

	on_key(key);
</script>

{#snippet choices(
	files: MentionListing | undefined,
	targets: MentionTarget[],
)}
	<MentionResults
		bind:this={results}
		files={files ?? { entries: [], omitted: false }}
		{targets}
		{onaddress}
		{mention}
		{messages}
		{source}
		{dimensions}
		{theme}
		{onchoose}
	/>
{/snippet}

<PickerFrame
	compact
	{theme}
	title={clip_line(
		title,
		Math.max(10, dimensions.width - 12),
		text_width,
	)}
>
	{#await listing}
		<Text fg={theme.muted} content="Loading…" />
	{:then files}
		{#await addresses}
			{#if files}
				{@render choices(files, [])}
			{:else}
				<Text fg={theme.muted} content="Loading…" />
			{/if}
		{:then targets}
			{#if files || targets.length || scoped}
				{@render choices(files, targets)}
			{:else}
				<Text
					fg={theme.warning}
					content="Cannot list this directory   Esc close"
				/>
			{/if}
		{/await}
	{/await}
</PickerFrame>
