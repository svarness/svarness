<script lang="ts">
	import type {
		settings_layout,
		SettingsRow,
		TextRow,
	} from '@svarness/app/settings/rows';
	import type { Settings } from '@svarness/app/settings/settings.svelte';
	import { clip_label } from '@svarness/app/status';
	import { status_badge, type Theme } from '@svarness/presentation';
	import { Box, Text } from '../primitives/index.ts';

	let {
		f,
		active,
		arrows,
		editing,
		settings,
		theme,
		layout,
		indent,
		onsave,
	}: {
		f: SettingsRow;
		active: boolean;
		arrows: boolean;
		editing: boolean;
		settings: Settings;
		theme: Theme;
		layout: ReturnType<typeof settings_layout>;
		indent: number;
		onsave: (field: TextRow, value: string) => void;
	} = $props();

	const label_width = $derived(
		f.kind === 'heading'
			? layout.heading_width
			: layout.label_width - indent,
	);

	function value(text: string) {
		return clip_label(text, layout.value_width - (arrows ? 2 : 0));
	}

	const editor = $derived(
		active && editing && f.kind === 'text' ? f : undefined,
	);

	const value_color = $derived(
		active ? theme.text : theme.syntax.type,
	);
</script>

<Box width={label_width + 2} flexShrink={0}>
	<Text
		pre
		bold={f.kind === 'heading'}
		fg={active ? theme.accent : theme.text}
		content={'  ' + clip_label(f.label, label_width)}
	/>
</Box>
<Box width={2} flexShrink={0}>
	{#if editor || arrows}
		<Text fg={theme.accent} content={editor ? '›' : '‹'} />
	{/if}
</Box>
{#if editor}
	{const field = $derived(editor)}
	<input
		flexGrow={1}
		value={'save' in field ? field.value : settings.get(field.key)}
		{@attach (el) => {
			el.renderable.focus();
		}}
		placeholder={field.placeholder}
		textColor={theme.text}
		focusedTextColor={theme.text}
		backgroundColor={theme.background}
		focusedBackgroundColor={theme.background}
		placeholderColor={theme.muted}
		cursorColor={theme.accent}
		onSubmit={(value) => {
			onsave(field, value.trim());
		}}
	/>
{:else if f.kind === 'heading'}
	{#if layout.summaries && f.hint}
		<Text fg={theme.muted} content={f.hint} />
	{/if}
{:else if f.kind === 'toggle'}
	<Text
		fg={f.tone ? theme[f.tone] : value_color}
		content={value(f.value)}
	/>
{:else if 'save' in f}
	<Text
		fg={f.value ? value_color : theme.muted}
		content={value(f.value || f.placeholder)}
	/>
{:else if f.kind === 'extension'}
	<Text
		fg={active ? theme.text : f.tone ? theme[f.tone] : value_color}
		content={value(f.value)}
	/>
{:else if
	f.kind === 'group' || f.kind === 'file' || f.kind === 'action'
}
	<Text
		fg={
			active
				? theme.text
				: f.kind === 'group' && f.tone
					? theme[f.tone]
					: value_color
		}
		content={
			f.kind === 'action'
				? 'Enter'
				: f.kind === 'group' && f.value
					? value(f.value)
					: 'Open ›'
		}
	/>
{:else if active && f.key === 'badge_style'}
	{const preview = $derived(
		status_badge(
			settings.shown(f),
			'info',
			theme,
			settings.badge_style,
		),
	)}
	<Text pre {...preview.style} content={preview.text} />
{:else}
	<Text
		fg={
			f.kind === 'text' && !settings.get(f.key)
				? theme.muted
				: value_color
		}
		content={value(settings.shown(f))}
	/>
{/if}
{#if arrows}<Text fg={theme.accent} content=" ›" />{/if}
