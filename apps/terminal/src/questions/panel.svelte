<script lang="ts">
	import type { Choice } from '@svarness/app/commands/commands';
	import {
		answer_fits,
		format_selection,
		max_text,
		type Ask,
		type Questions,
		type SelectionAnswer,
	} from '@svarness/app/questions';
	import { clip_label } from '@svarness/app/status';
	import {
		answer_length_hint,
		shortcuts,
		step_picker,
	} from '@svarness/presentation';
	import { get_primitives } from '@svarness/ui';
	import Hints from '@svarness/ui/key-hints.svelte';
	import PickerFrame from '@svarness/ui/picker-frame.svelte';
	import { onKeyPress } from 'opentui-svelte';
	import { untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import CommandPicker from '../composer/command-picker.svelte';
	import { use_dimensions } from '../dimensions.ts';
	import type { PanelProps } from '../extensions/extension.ts';

	let {
		questions,
		ask,
		theme,
	}: { questions: Questions; ask: Ask } & PanelProps = $props();

	const { Box, Text, Input, Scroll, text_width } = get_primitives();
	const dimensions = use_dimensions();
	const width = $derived(Math.min(78, dimensions.width));

	const { items, id } = untrack(() => ask);
	const grouped = items.length > 1;

	type Draft = {
		filter: string;
		ticked: SvelteSet<string>;
		typing: boolean;
		text: string;
		answer?: SelectionAnswer;
	};

	const drafts = $state<Draft[]>(
		items.map((item) => ({
			filter: '',
			ticked: new SvelteSet<string>(),
			typing: !item.options.length,
			text: '',
		})),
	);

	let index = $state(0);
	const review = $derived(index === items.length);
	const complete = $derived(drafts.every((d) => d.answer));
	const current = $derived(items[index]);
	const draft = $derived(drafts[index]);
	const tab_width = $derived(Math.floor(width / items.length));

	const other: Choice = {
		id: 'other',
		label: 'Other…',
		description: 'type your own answer',
	};

	const listed = $derived(
		current.options.map((option, i) => ({
			id: String(i),
			label: option.label,
			description: option.description ?? '',
		})),
	);

	const shown = $derived([
		...listed.filter((o) =>
			`${o.label} ${o.description}`
				.toLowerCase()
				.includes(draft.filter.toLowerCase()),
		),
		...(current.free_text ? [other] : []),
	]);

	const checked = $derived(
		new Map(listed.map((o) => [o.id, draft.ticked.has(o.id)])),
	);

	const picked = $derived(
		listed.flatMap((o) => (draft.ticked.has(o.id) ? [o.label] : [])),
	);

	const selected_id = $derived(
		listed.find((o) => o.label === draft.answer?.picked[0])?.id,
	);

	const error = $derived(
		answer_length_hint(draft.text.trim().length, max_text),
	);

	function toggle(option: Choice) {
		draft.answer = undefined;

		if (!draft.ticked.delete(option.id)) draft.ticked.add(option.id);
	}

	function confirm_answer(answer: SelectionAnswer) {
		if (!grouped) {
			questions.answer(id, { kind: 'answered', ...answer });

			return;
		}

		if (!answer_fits(current, answer)) return;
		draft.answer = answer;
		const next = drafts.findIndex((d, i) => i > index && !d.answer);

		if (complete) index = items.length;
		else index = next < 0 ? drafts.findIndex((d) => !d.answer) : next;
	}

	function choose(option: Choice) {
		if (option === other) draft.typing = true;
		else
			confirm_answer({
				picked: picked.length ? picked : [option.label],
			});
	}

	function typed() {
		const text = draft.text.trim();

		if (text) confirm_answer({ picked, text });
		else if (listed.length) draft.typing = false;
	}

	function submit() {
		const answers = drafts.flatMap((d) =>
			d.answer ? [d.answer] : [],
		);

		questions.answer(id, { kind: 'submitted', answers });
	}

	const dismiss = () => questions.answer(id, { kind: 'dismissed' });

	onKeyPress((key) => {
		if (key.defaultPrevented || key.ctrl || key.meta) return;

		if (grouped && key.name === 'tab') {
			index = step_picker(
				index,
				key.shift ? -1 : 1,
				items.length + Number(complete),
			);
		} else if (key.name === 'escape') {
			if (review || !listed.length) dismiss();
			else if (draft.typing) draft.typing = false;
			else return;
		} else if (
			review &&
			(key.name === 'return' || key.name === 'kpenter')
		)
			submit();
		else return;
		key.preventDefault();
	});

	const fits = $derived(
		!current.question.includes('\n') &&
			text_width(current.question) <= width - 6,
	);

	const title = $derived(fits ? current.question : 'Question');
</script>

<Box {width} flexShrink={0}>
	{#if grouped}
		<Box flexDirection="row" backgroundColor={theme.surface}>
			{#each items as item, i (i)}
				{const label = $derived(
					tab_width < 8
						? String(i + 1)
						: clip_label(item.title || item.question, tab_width - 3),
				)}
				<Box
					width={tab_width}
					backgroundColor={i === index ? theme.accent : theme.surface}
					onclick={() => (index = i)}
				>
					<Text
						pre
						bold={i === index}
						fg={i === index ? theme.background : theme.text}
						content={`${drafts[i].answer ? '✓' : ' '} ${label}`}
					/>
				</Box>
			{/each}
		</Box>
	{/if}
	{#if review}
		<PickerFrame compact {theme} title="Review answers">
			<Scroll
				focused
				height={Math.min(
					items.length * 3,
					Math.max(3, dimensions.height - 6),
				)}
			>
				{#each items as item, i (i)}
					<Box
						flexShrink={0}
						marginTop={i ? 1 : 0}
						onclick={() => (index = i)}
					>
						<Text fg={theme.muted} wrap content={item.question} />
						<Text
							fg={theme.text}
							wrap
							bold
							content={format_selection(drafts[i].answer!).label}
						/>
					</Box>
				{/each}
			</Scroll>
			<Box flexDirection="row" gap={1}>
				<Text
					fg={theme.accent}
					bold
					onclick={submit}
					content="Enter submit"
				/>
				<Text
					fg={theme.muted}
					onclick={() => (index = 0)}
					content="Tab edit"
				/>
				<Text
					fg={theme.muted}
					onclick={dismiss}
					content="Esc dismiss"
				/>
			</Box>
		</PickerFrame>
	{:else}
		{#if !fits}
			<PickerFrame compact {theme}>
				<Text pre wrap fg={theme.text} content={current.question} />
			</PickerFrame>
		{/if}
		{#key index}
			{#if draft.typing}
				<PickerFrame compact {theme} {title}>
					<Input
						focused
						masked={current.masked}
						value={draft.text}
						max_length={Number.MAX_SAFE_INTEGER}
						oninput={(value) => {
							draft.text = value;
							draft.answer = undefined;
						}}
						placeholder={
							current.masked
								? 'Paste or type a secret…'
								: 'Your answer…'
						}
						fg={theme.text}
						bg={theme.surface}
						onsubmit={typed}
					/>
					{#if error}
						<Text wrap fg={theme.danger} content={error} />
					{/if}
					<Hints
						{theme}
						hints={shortcuts(!error && ['Enter', 'answer'], [
							'Esc',
							listed.length ? 'back to the list' : 'dismiss',
						])}
					/>
				</PickerFrame>
			{:else}
				<CommandPicker
					{title}
					options={shown}
					{theme}
					checked={current.multiple ? checked : undefined}
					ontoggle={current.multiple ? toggle : undefined}
					initial_filter={draft.filter}
					{selected_id}
					onfilter={(text) => (draft.filter = text)}
					placeholder={
						current.multiple
							? 'Type to filter   Space ticks, Enter answers'
							: 'Type to filter…'
					}
					onchoose={choose}
					onclose={dismiss}
				/>
			{/if}
		{/key}
		{#if grouped}
			<Box backgroundColor={theme.surface}>
				<Hints
					{theme}
					hints={shortcuts(
						['', ' ' + (index + 1) + '/' + items.length],
						['Tab', 'next'],
						['Shift+Tab', 'back'],
					)}
				/>
			</Box>
		{/if}
	{/if}
</Box>
