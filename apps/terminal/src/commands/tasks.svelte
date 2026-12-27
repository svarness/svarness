<script lang="ts">
	import { now } from '@svarness/app/clock.svelte';
	import { clip_label } from '@svarness/app/status';
	import type { Conversation } from '@svarness/core';
	import {
		ansi_spans,
		command_one_line,
		command_outcome,
		command_tone,
		picker_rows,
		picker_start,
		shortcuts,
		step_picker,
		task_heading,
		type Theme,
	} from '@svarness/presentation';
	import { get_primitives } from '@svarness/ui';
	import Hints from '@svarness/ui/key-hints.svelte';
	import ListRow from '@svarness/ui/list-row.svelte';
	import PickerFrame from '@svarness/ui/picker-frame.svelte';
	import StyledText from '@svarness/ui/styled-text.svelte';
	import { untrack } from 'svelte';
	import { use_dimensions } from '../dimensions.ts';
	import { ScrollWatch } from '../scroll-watch.svelte.ts';

	let {
		tasks,
		theme,
		onclose,
	}: {
		tasks: Conversation['tasks'];
		theme: Theme;
		onclose: () => void;
	} = $props();

	const { Text, on_key } = get_primitives();
	const dimensions = use_dimensions();
	const width = $derived(Math.min(96, dimensions.width));
	const scroll = new ScrollWatch();
	const all = $derived([...tasks.foreground, ...tasks.items]);
	let selected = $state(untrack(() => all[0]?.id));
	let error = $state('');

	const index = $derived(
		Math.max(
			0,
			all.findIndex((item) => item.id === selected),
		),
	);

	const task = $derived(all[index]);
	const foreground = $derived(index < tasks.foreground.length);
	const running = $derived(task?.status === 'running');
	const count = $derived(picker_rows(dimensions.height));
	const start = $derived(picker_start(index, count));
	const visible = $derived(all.slice(start, start + count));

	function select(id: string) {
		error = '';
		selected = id;
	}

	on_key((key) => {
		if (key.ctrl || key.alt || key.shift) return false;

		if (key.name === 'escape') onclose();
		else if (!task) return false;
		else if (key.name === 'up' || key.name === 'down') {
			const next = step_picker(
				index,
				key.name === 'up' ? -1 : 1,
				all.length,
			);

			select(all[next].id);
		} else if (key.name === 'end') scroll.glide('bottom');
		else if (key.name === 'home') scroll.glide('top');
		else if (scroll.key(key)) return true;
		else if (running) {
			try {
				if (
					foreground &&
					(key.name === 'b' ||
						(key.name === 'w' && task.bang !== '!!'))
				)
					select(tasks.background(task.id, key.name === 'w').id);
				else if (!foreground && key.name === 'x')
					tasks.cancel(task.id);
				else return false;
			} catch (cause) {
				error =
					cause instanceof Error ? cause.message : String(cause);
			}
		} else return false;

		return true;
	});
</script>

<PickerFrame compact title="Shell tasks" {theme} {width} height="90%">
	{#each visible as item, i (item.id)}
		{const where = $derived(
			start + i < tasks.foreground.length
				? 'foreground'
				: command_outcome(item),
		)}
		<ListRow
			{theme}
			active={item.id === task.id}
			onclick={() => select(item.id)}
			content={clip_label(
				`${item.id}  ${where}  ${item.bang ?? '$'} ${command_one_line(item.command)}`,
				width - 6,
			)}
		/>
	{/each}
	{#if task}
		<Text
			fg={theme.border}
			content={'─'.repeat(Math.max(1, width - 4))}
		/>
		<Text
			fg={theme[command_tone(task)]}
			content={
				task_heading(task, running ? now() : undefined) +
				(task.wake ? '  • wake' : '')
			}
		/>
		{#key task.id}
			<scrollbox
				flexGrow={1}
				flexBasis={0}
				minHeight={1}
				scrollX={false}
				stickyScroll
				stickyStart="bottom"
				{@attach (el) => scroll.attach(el.renderable, theme, 'on')}
			>
				<Text
					fg={theme.muted}
					pre
					wrap
					content={`${task.cwd}  ${task.bang ?? '$'} ${task.command}`}
				/>
				<StyledText
					{theme}
					wrap
					spans={ansi_spans(task.output, theme)}
				/>
				{#if task.error}
					<Text fg={theme.danger} wrap content={task.error} />
				{/if}
				{#if task.full_output_path}
					<Text
						fg={theme.muted}
						wrap
						content={`Full output: ${task.full_output_path}`}
					/>
				{:else if task.full_output_error}
					<Text
						fg={theme.danger}
						wrap
						content={task.full_output_error}
					/>
				{/if}
			</scrollbox>
		{/key}
		{#if error}<Text fg={theme.danger} wrap content={error} />{/if}
		{#if running}
			<Hints
				{theme}
				hints={
					foreground
						? shortcuts(
								['b', 'background'],
								task.bang !== '!!' && ['w', 'background + wake'],
							)
						: shortcuts(['x', 'cancel'])
				}
			/>
		{/if}
		<Hints
			{theme}
			hints={shortcuts(
				['↑↓', 'task'],
				['Pg↑↓', 'scroll'],
				['End', 'live'],
				['Esc', 'close'],
			)}
		/>
	{:else}
		<Text fg={theme.muted} content="No shell tasks." />
		<Text
			fg={theme.text}
			wrap
			content="/tasks start <command> runs in the background. Use /tasks wake <command> to also ask the model to follow up."
		/>
		<Hints {theme} hints={shortcuts(['Esc', 'close'])} />
	{/if}
</PickerFrame>
