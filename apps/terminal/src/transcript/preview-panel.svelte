<script lang="ts">
	import { MarkdownDocument } from '@svarness/markdown';
	import { shortcuts } from '@svarness/presentation';
	import {
		directive_data,
		get_primitives,
		set_directive_data,
	} from '@svarness/ui';
	import Markdown from '@svarness/ui/markdown.svelte';
	import { onMount } from 'svelte';
	import type { PanelProps } from '../extensions/extension.ts';
	import Image from '../primitives/image.svelte';
	import SidePanel from '../primitives/side-panel.svelte';
	import SourceText from '../primitives/source-text.svelte';
	import { DiffReview, type Preview } from './preview.svelte.ts';

	let {
		spec,
		signal,
		theme,
		onclose,
		toggle,
		panel_width,
		activate,
		active = true,
	}: PanelProps & {
		spec: Preview;
		signal: AbortSignal;
		toggle: () => void;
		panel_width: number;
		activate?: () => void;
		active?: boolean;
	} = $props();

	const { Text } = get_primitives();

	set_directive_data({ badge_style: directive_data().badge_style });

	const navigation = $derived(
		spec instanceof DiffReview
			? shortcuts(
					['Tab', 'next'],
					['Shift+Tab', 'back'],
					['↑↓', 'scroll'],
				)
			: shortcuts(
					spec.language === 'markdown'
						? ['Tab', spec.source ? 'render' : 'source']
						: ['PgUp/PgDn', 'scroll'],
					['', 'Read only'],
				),
	);

	function tab(shift: boolean) {
		if (spec instanceof DiffReview) spec.tab(shift);
		else spec.source = !spec.source;
	}

	function change_mode(top: number) {
		spec.scroll_top = top;
		toggle();
	}

	onMount(() => {
		if (activate) return;
		const close = () => onclose();
		const lifetime = signal;

		if (lifetime.aborted) return close();
		lifetime.addEventListener('abort', close, { once: true });

		return () => lifetime.removeEventListener('abort', close);
	});
</script>

<SidePanel
	{theme}
	{onclose}
	title={spec.title}
	footer={navigation}
	ontab={
		spec instanceof DiffReview || spec.language === 'markdown'
			? tab
			: undefined
	}
	pin={{
		width: panel_width,
		active,
		activate,
		top: spec.scroll_top,
		toggle: change_mode,
	}}
>
	{#snippet children(width, center_line)}
		{#if spec instanceof DiffReview}
			<Text
				fg={theme.text}
				bold
				content={`${spec.selected + 1} of ${spec.entries.length} • ${spec.entry.path}`}
			/>
			<Text fg={theme.muted} content={spec.entry.source} />
			{#each spec.rows as row (row)}
				<Text pre wrap fg={theme[row.tone]} content={row.content} />
			{/each}
		{:else}
			{#await spec.file}
				<Text fg={theme.muted} content="Reading file…" />
			{:then file}
				<Text fg={theme.accent} content={file.label} />
				{#if typeof file.body !== 'string'}
					<Image
						source={file.body}
						alt={file.label}
						{width}
						area="files"
					/>
				{:else if !file.body}
					<Text fg={theme.muted} content="(empty file)" />
				{:else if spec.language === 'markdown' && !spec.source}
					{const doc = $derived(MarkdownDocument.parse(file.body))}
					<Markdown
						node={doc.root}
						{theme}
						{width}
						directory={file.directory}
						area="files"
					/>
				{:else}
					<SourceText
						text={file.body}
						language={spec.language}
						{theme}
						line={spec.line}
						{center_line}
					/>
				{/if}
			{:catch error}
				<Text
					fg={theme.danger}
					content={
						error instanceof Error
							? error.message
							: 'File preview unavailable.'
					}
				/>
			{/await}
		{/if}
	{/snippet}
</SidePanel>
