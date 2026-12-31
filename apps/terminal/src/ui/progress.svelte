<script lang="ts">
	import { bar } from '@svarness/presentation';
	import { Span, Text } from '../primitives/index.ts';
	import { bar_cells, bar_label } from './bar-labels.ts';
	import { block_theme } from './context.ts';
	import { text_of, view_number } from './views.ts';

	let {
		value,
		max,
		label,
	}: { value?: number; max?: number; label?: string } = $props();

	const current = block_theme();
	const theme = $derived(current());
	const padded = bar_label();
	const total = $derived(view_number(max, 100));

	const fraction = $derived(
		total > 0
			? Math.min(1, Math.max(0, view_number(value, 0) / total))
			: 0,
	);
</script>

<Text fg={theme.text} pre>
	<Span fg={theme.muted}>{padded(text_of(label))}</Span><Span
		fg={fraction >= 1 ? theme.success : theme.accent}
	>
		{bar(fraction, bar_cells)}
	</Span>{' ' + Math.round(fraction * 100) + '%'}
</Text>
