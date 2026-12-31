<script lang="ts">
	import { clip_label } from '@svarness/app/status';
	import {
		clock_text,
		disclosure_marker,
		money,
		span_time_text,
		type Theme,
		type VisiblePrompt,
	} from '@svarness/presentation';
	import { Span, Text, text_width } from '../primitives/index.ts';

	let {
		prompt,
		run,
		open,
		active,
		width,
		theme,
		onclick,
	}: {
		prompt: VisiblePrompt;
		run: VisiblePrompt['runs'][number];
		open: boolean;
		active: boolean;
		width: number;
		theme: Theme;
		onclick: () => void;
	} = $props();

	const title = $derived(
		`Prompt ${prompt.ordinal + 1}` +
			(prompt.count > 1 ? ` › Run ${run.number}` : ''),
	);

	const duration = $derived(
		span_time_text(run.ended_at - run.started_at),
	);

	const badge = $derived(run.failures ? ` ✗${run.failures}` : '');

	const notes = $derived.by(() => {
		const fields = [
			run.reverted,
			run.cost_usd ? money(run.cost_usd) : '',
			`${run.spans.length} ${run.spans.length === 1 ? 'span' : 'spans'}`,
			clock_text(run.started_at),
		];

		let text = '';

		for (const field of fields) {
			if (
				field &&
				text_width(title + badge + duration + text + field) + 8 <=
					width
			)
				text += '  ' + field;
		}

		return text;
	});

	const name = $derived(
		clip_label(title, width - 5 - badge.length - duration.length),
	);

	const pad = $derived(
		Math.max(
			1,
			width - 4 - text_width(name + notes + badge + duration),
		),
	);
</script>

<Text
	pre
	{onclick}
	fg={theme.muted}
	bg={active ? theme.background : undefined}
>
	<Span fg={theme.accent} bold>
		{'  ' + disclosure_marker(open) + name}
	</Span><Span fg={theme.danger}>{badge}</Span><Span>
		{notes}{' '.repeat(pad)}{duration}
	</Span>
</Text>
