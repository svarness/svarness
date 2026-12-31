<script lang="ts">
	import { widget_args_text } from '@svarness/core';
	import type { WidgetRecord } from '@svarness/domain';
	import {
		ago_short,
		check_widget_data,
		clip_text,
		code_lines,
		file_widget_data,
		git_tone,
		git_widget_data,
		path_language,
		widget_file_lines,
		widget_git_entries,
		widget_status_prefix,
		widget_text_lines,
		widget_tone,
		type CodeColors,
	} from '@svarness/presentation';
	import {
		bordered_frame,
		Box,
		Span,
		Text,
		text_room,
		text_width,
	} from '../../primitives/index.ts';
	import CheckOutput from '../check/output.svelte';
	import { directive_data } from '../directives/data.ts';
	import StyledText from '../styled-text.svelte';
	import { ticker } from '../ticker.ts';

	let {
		widget,
		theme,
		onclose,
		onpin,
		width,
	}: {
		widget: WidgetRecord;
		theme: CodeColors;
		onclose?: () => void;
		onpin?: () => void;
		width?: number;
	} = $props();

	const app_room = text_room();

	const room = $derived(width ?? app_room());

	const data = directive_data();
	const clock = ticker(1000);

	const live = $derived(widget.live !== false);

	const check = $derived(check_widget_data(widget));

	const color = $derived(
		theme[widget_tone(live, widget.value.status, check?.exit_code)],
	);

	const args = $derived(widget_args_text(widget.args, true));

	const updated = $derived(
		live
			? ago_short(
					widget.updated_at,
					(data.now ?? (() => (clock(), Date.now())))(),
				)
			: '',
	);

	const tail = $derived(live ? updated : 'last value');

	const head_args = $derived.by(() => {
		if (!args) return '';
		const controls = (onpin && live ? 8 : 0) + (onclose ? 2 : 0);
		const fixed = `● ${widget_status_prefix(live)}${widget.source}  • ${tail}`;
		const space = room - controls - text_width(fixed);

		return clip_text(args, Math.max(3, space), text_width);
	});

	const file = $derived(file_widget_data(widget.value.data));
	const git = $derived(git_widget_data(widget.value.data));

	const file_lines = $derived(
		code_lines(
			(file?.text ?? '').replaceAll('\t', '  '),
			path_language(file?.path ?? ''),
		),
	);

	const gutter = $derived(String(file_lines.length).length);

	const file_title = $derived(
		`${file?.path} • ${file?.lines} ${file?.lines === 1 ? 'line' : 'lines'}`,
	);
</script>

<Box {...bordered_frame(color, theme)}>
	<Box flexDirection="row" flexShrink={0}>
		<Box flexGrow={1} flexShrink={1}>
			<Text pre fg={theme.muted}>
				<Span fg={color}>●</Span>
				{widget_status_prefix(live)}<Span bold fg={theme.text}>
					{widget.source}
				</Span>{head_args ? ' ' + head_args : ''} • {tail}
			</Text>
		</Box>
		{#if onpin && live}
			<Box paddingLeft={1} flexShrink={0}>
				<Text fg={theme.accent} onclick={onpin} content="pin ^P" />
			</Box>
		{/if}
		{#if onclose}
			<Box paddingLeft={1} flexShrink={0}>
				<Text fg={theme.muted} onclick={onclose} content="×" />
			</Box>
		{/if}
	</Box>
	{#if check}
		<CheckOutput
			{theme}
			{width}
			command={check.command}
			exit_code={check.exit_code}
			output={check.output}
		/>
	{:else if widget.value.status === 'error'}
		<Text wrap pre fg={theme.danger} content={widget.value.text} />
	{:else if widget.source === 'file'}
		{#if file}
			<Text pre fg={theme.muted} content={file_title} />
			<Box flexShrink={0}>
				{#each file_lines.slice(0, widget_file_lines) as row, i (i)}
					<StyledText
						{theme}
						gutter={String(i + 1).padStart(gutter) + ' │ '}
						segments={row}
						width={room}
					/>
				{/each}
			</Box>
			{#if (file.lines ?? 0) > widget_file_lines}
				<Text
					fg={theme.muted}
					content={`… ${(file.lines ?? 0) - widget_file_lines} more lines`}
				/>
			{/if}
		{:else}
			<Text
				fg={theme.muted}
				content={widget.value.text || 'Reading…'}
			/>
		{/if}
	{:else if widget.source === 'git_status'}
		{#if git}
			<Text fg={theme.text}>
				<Span fg={theme.muted}>branch</Span>
				{git.branch}{git.entries.length ? '' : ' • clean'}
			</Text>
			{#each git.entries.slice(0, widget_git_entries) as entry, i (i)}
				<Text pre fg={theme.text}>
					<Span fg={theme[git_tone(entry.status)]}>
						{entry.status.padEnd(2)}
					</Span>
					{entry.path}
				</Text>
			{/each}
			{#if git.entries.length > widget_git_entries}
				<Text
					fg={theme.muted}
					content={`… ${git.entries.length - widget_git_entries} more`}
				/>
			{/if}
		{:else}
			<Text
				fg={theme.muted}
				content={widget.value.text || 'Reading…'}
			/>
		{/if}
	{:else if widget.source === 'check'}
		<Text wrap fg={theme.warning} content={widget.value.text} />
	{:else if widget.source === 'usage' && live}
		<Text
			pre
			wrap
			fg={theme.text}
			content={widget.value.text || 'Loading usage…'}
		/>
	{:else}
		<Text
			wrap
			pre
			fg={theme.text}
			content={widget.value.text
				.split('\n')
				.slice(0, widget_text_lines)
				.join('\n')}
		/>
	{/if}
</Box>
