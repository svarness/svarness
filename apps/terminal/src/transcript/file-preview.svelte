<script lang="ts">
	import type { AppServices } from '@svarness/app/services';
	import {
		preview_line,
		preview_path,
	} from '@svarness/app/transcript/link-href';
	import { MarkdownDocument } from '@svarness/markdown';
	import { path_language, shortcuts } from '@svarness/presentation';
	import {
		directive_data,
		get_primitives,
		set_directive_data,
	} from '@svarness/ui';
	import Markdown from '@svarness/ui/markdown.svelte';
	import { dirname } from 'node:path';
	import { onKeyPress } from 'opentui-svelte';
	import type { PanelProps } from '../extensions/extension.ts';
	import Image from '../primitives/image.svelte';
	import SidePanel from '../primitives/side-panel.svelte';
	import SourceText from '../primitives/source-text.svelte';

	let {
		href,
		read,
		theme,
		onclose,
	}: PanelProps & {
		href: string;
		read: AppServices['read_file'];
	} = $props();

	const { Text } = get_primitives();

	set_directive_data({ badge_style: directive_data().badge_style });

	const language = $derived(path_language(href.split(/[?#]/, 1)[0]));
	const markdown = $derived(language === 'markdown');
	const line = $derived(preview_line(href));
	let source = $derived(line !== undefined);
	const toggle = $derived(source ? 'render' : 'source');

	onKeyPress((key) => {
		if (key.name !== 'tab' || !markdown) return;
		source = !source;
		key.preventDefault();
	});

	const preview = $derived(
		preview_path(href).then(async ({ file, label }) => ({
			label,
			directory: dirname(file),
			body: await read(file),
		})),
	);
</script>

<SidePanel
	{theme}
	{onclose}
	title="File preview"
	footer={shortcuts(
		['', 'Read only'],
		markdown ? ['Tab', toggle] : ['PgUp/PgDn', ''],
		['Esc', 'close'],
	)}
>
	{#snippet children(width, center_line)}
		{#await preview}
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
			{:else if markdown && !source}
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
					{language}
					{theme}
					{line}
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
	{/snippet}
</SidePanel>
