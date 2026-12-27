<script lang="ts">
	import {
		disclosure_marker,
		type ActivityContent,
		type ThemeColors,
	} from '@svarness/presentation';
	import type { Snippet } from 'svelte';
	import {
		fold_rule,
		fold_state,
		items,
		type FoldItem,
	} from './folds.ts';
	import { get_primitives } from './primitives.ts';
	import {
		full_duration_rows,
		reveal_rows,
	} from './reveal-rows.svelte.ts';
	import StyledText from './styled-text.svelte';

	let {
		item,
		theme,
		tone = 'accent',
		summary,
		pre = false,
		header,
		label,
		heading,
		error,
		children,
		lines,
		collapsed,
		lead = 0,
		open,
		foldable = true,
		ontoggle,
	}: Partial<ActivityContent> & {
		item: FoldItem;
		theme: ThemeColors;
		tone?: keyof ThemeColors;
		summary?: string;
		pre?: boolean;
		header?: Snippet<[shown: boolean]>;
		label?: Snippet<[shown: boolean, marker: string]>;
		error?: string;
		children?: Snippet;
		collapsed?: Snippet;
		lead?: number;
		open?: boolean;
		foldable?: boolean;
		ontoggle?: () => void;
	} = $props();

	const { Box, Text } = get_primitives();
	const color = $derived(theme[tone]);

	const heading_color = $derived(
		tone === 'danger' || tone === 'muted' ? color : theme.text,
	);

	const line = $derived(items[item].line);

	const beside = $derived(
		line === 'none'
			? {}
			: {
					border: ['left'] as const,
					borderColor: line === 'border' ? theme.border : color,
					paddingLeft: 1,
				},
	);

	const details = $derived(!!(lines || children));
	const folds = fold_state();
	const rule = $derived(fold_rule(item, folds, open));
	const can_fold = $derived(details && foldable && rule.foldable);
	const open_first = $derived(rule.open);
	const all = $derived(rule.all);

	// A click lasts until the default changes or Ctrl+T sets every row.
	const start = $derived({ open: open_first, all });
	let expanded = $derived(start.open);
	const shown = $derived(!can_fold || expanded);

	const marker = $derived(can_fold ? disclosure_marker(shown) : '');

	function toggle() {
		if (ontoggle) ontoggle();
		else expanded = !expanded;
	}

	let height = $state(full_duration_rows);
	let preview_height = $state(0);
	const base = $derived(collapsed ? preview_height : lead);

	const reveal = reveal_rows(
		() => shown,
		() => Math.max(1, height - base),
	);

	const count = $derived(details ? reveal() : 0);

	// A custom header owns the toggle and the focusable controls below it.
	const onclick = $derived(can_fold && !header ? toggle : undefined);
</script>

<Box flexShrink={0}>
	{#if header}
		{@render header(shown)}
	{:else}
		<StyledText
			{theme}
			{onclick}
			fg={heading_color}
			{pre}
			wrap={!pre || shown}
			spans={[
				{ text: marker, style: { fg: color } },
				...(heading?.(shown, marker) ?? []),
			]}
		>
			{#if label}
				{@render label(shown, marker)}
			{:else if summary}
				{summary}
			{/if}
		</StyledText>
	{/if}
	{#if error && shown}
		<Box flexShrink={0} {...beside} ontextclick={onclick}>
			<Text fg={theme.danger} content={error} />
		</Box>
	{/if}
	{#if count}
		<Box
			flexShrink={0}
			{...beside}
			height={count + base < height ? count + base : undefined}
			overflow="hidden"
			ontextclick={onclick}
		>
			<Box flexShrink={0} on_height={(rows) => (height = rows)}>
				{#if lines}
					{#each lines() as row, i (i)}
						<StyledText {...row} frame="label" />
					{/each}
				{:else}
					{@render children?.()}
				{/if}
			</Box>
		</Box>
	{:else if collapsed}
		<Box
			flexShrink={0}
			{...beside}
			on_height={(rows) => (preview_height = rows)}
			ontextclick={onclick}
		>
			{@render collapsed()}
		</Box>
	{/if}
</Box>
