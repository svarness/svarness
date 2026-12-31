<script lang="ts">
	import { string_width } from '@svarness/app/string-width';
	import {
		clip_line,
		duration_text,
		hint_spans,
		shortcuts,
		type Theme,
	} from '@svarness/presentation';
	import { MouseButton } from 'opentui-svelte/core';
	import type { PromptNavigator } from '../transcript/navigator.svelte.ts';
	import { ticker } from '../ui/ticker.ts';
	import Box from './box.svelte';
	import { vertical_tick } from './smooth-scroll.ts';
	import Span from './span.svelte';
	import Text from './text.svelte';

	let {
		navigator: nav,
		theme,
	}: { navigator: PromptNavigator; theme: Theme } = $props();

	const status = {
		prompt: { priority: 0, tone: 'muted', label: '' },
		edited: { priority: 1, tone: 'success', label: 'Edited' },
		failed: { priority: 2, tone: 'warning', label: 'Command failed' },
		error: { priority: 3, tone: 'danger', label: 'Error' },
	} as const;

	const clock = ticker(1000);
	const total = $derived(nav.turns.length);
	const count = $derived(Math.min(9, nav.height, total));
	const top = $derived(Math.floor((nav.height - count) / 2));
	let hover = $state<number>();

	// Keep failures discoverable even when several prompts share a mark.
	const markers = $derived(
		Array.from({ length: count }, (_, row) => {
			const first = Math.floor((row * total) / count);
			const last = Math.floor(((row + 1) * total) / count) - 1;
			let target = last === total - 1 ? last : first;

			for (let i = first; i <= last; i++) {
				if (
					status[nav.turns[i].kind].priority >
					status[nav.turns[target].kind].priority
				)
					target = i;
			}

			return { first, last, target };
		}),
	);

	const preview = $derived(
		hover === undefined ? undefined : nav.turns[hover],
	);

	const width = $derived(Math.min(56, nav.width - 1));
	const framed = $derived(nav.height >= 3);
	const edges = $derived(framed ? 2 : 0);

	const card = $derived.by(() => {
		const index = hover;

		if (!preview || index === undefined || width <= 4) return;
		const latest = index === total - 1;
		const live = latest && nav.live;
		const start = nav.chat.run_started_at;

		const elapsed =
			live && start
				? (clock(), Date.now() - start)
				: preview.elapsed_ms;

		const heading = [
			`Turn ${index + 1}/${total}`,
			live ? 'Working' : latest && nav.unread ? 'New output' : '',
			status[preview.kind].label,
			elapsed === undefined ? '' : duration_text(elapsed),
		]
			.filter(Boolean)
			.join(' • ');

		const lines = [preview.prompt];

		if (preview.files.length) lines.push(preview.files.join(', '));

		const group = markers.find(
			({ first, last }) => first <= index && index <= last,
		);

		if (group && group.first !== group.last)
			lines.push(`Wheel: turns ${group.first + 1}–${group.last + 1}`);

		return {
			title: framed
				? clip_line(heading, width - 4, string_width)
				: undefined,
			rows: [
				...lines.map((line, i) => [
					{
						text: clip_line(line, width - 4, string_width),
						style: { fg: i ? theme.muted : theme.text },
					},
				]),
				hint_spans(
					shortcuts(['Alt+↑/↓', 'move'], ['Alt+J', 'return']),
					width - 4,
					string_width,
				),
			].slice(0, nav.height - edges),
		};
	});
</script>

{#if count}
	<box width={1} flexShrink={0} paddingTop={top}>
		{#each markers as { first, last, target } (first)}
			{const here = $derived(
				first <= nav.current && nav.current <= last,
			)}
			{const hot = $derived(
				hover !== undefined && first <= hover && hover <= last,
			)}
			{const signal = $derived(
				last === total - 1 && (nav.live || nav.unread),
			)}
			{const index = $derived.by(() => {
				if (hot && hover !== undefined) return hover;
				if (signal) return last;
				if (here) return nav.current;
				return target;
			})}
			{const kind = $derived(nav.turns[index].kind)}
			<text
				selectable={false}
				fg={
					hot || signal
						? theme.accent
						: here && kind === 'prompt'
							? theme.text
							: theme[status[kind].tone]
				}
				content={
					signal ? (nav.live ? '●' : '↓') : here || hot ? '━' : '─'
				}
				onMouseOver={() => (hover = index)}
				onMouseOut={() => (hover = undefined)}
				onMouseScroll={(event) => {
					hover = Math.min(
						last,
						Math.max(first, index + vertical_tick(event)),
					);
				}}
				onMouseDown={(event) => {
					if (event.button !== MouseButton.LEFT) return;
					nav.jump(index);
					hover = undefined;
				}}
			/>
		{/each}
	</box>
	{#if card}
		<box
			position="absolute"
			right={2}
			top={Math.floor((nav.height - card.rows.length - edges) / 2)}
			{width}
		>
			<Box
				border={framed ? true : ['left', 'right']}
				borderColor={theme.accent}
				title={card.title}
				titleColor={theme.accent}
				backgroundColor={theme.background}
				paddingX={1}
			>
				{#each card.rows as spans, i (i)}
					<Text pre selectable={false} fg={theme.muted}>
						{#each spans as span, j (j)}
							<Span {...span.style}>
								{span.text}
							</Span>
						{/each}
					</Text>
				{/each}
			</Box>
		</box>
	{/if}
{/if}
