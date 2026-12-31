<script lang="ts">
	import {
		check_heading,
		check_log,
		clip_text,
		type ThemeColors,
	} from '@svarness/presentation';
	import {
		Span,
		text_room,
		text_width,
	} from '../../primitives/index.ts';
	import ActivityRow from '../activity-row.svelte';
	import StyledText from '../styled-text.svelte';

	let {
		command,
		exit_code,
		output,
		theme,
		width,
	}: {
		command: string;
		exit_code: number | null;
		output: string;
		theme: ThemeColors;
		width?: number;
	} = $props();

	const room = text_room();
	const cells = $derived(width ?? room());
	const passed = $derived(exit_code === 0);
	const heading = $derived(check_heading(exit_code));

	const brief = $derived(
		clip_text(
			command,
			Math.max(1, cells - text_width(heading) - 5),
			text_width,
		),
	);

	const log = $derived(check_log(output, theme));

	const preview = $derived(
		passed ? undefined : log.preview(Math.max(1, cells), text_width),
	);

	const foldable = $derived(
		brief !== command ||
			(preview?.text ?? '') !== log.full.text.replace(/\r?\n$/, ''),
	);
</script>

{#snippet output_text(body: typeof log.full)}
	{#if body.text || !passed}
		<StyledText {body} {theme} wrap empty="(no output)" />
	{/if}
{/snippet}

{#snippet collapsed()}
	{#if preview}{@render output_text(preview)}{/if}
{/snippet}

<ActivityRow
	item="check"
	{theme}
	{foldable}
	tone={passed ? 'success' : 'danger'}
	collapsed={preview ? collapsed : undefined}
>
	{#snippet label(shown)}
		<Span bold>{heading}:</Span> {shown ? command : brief}
	{/snippet}
	{@render output_text(log.full)}
</ActivityRow>
