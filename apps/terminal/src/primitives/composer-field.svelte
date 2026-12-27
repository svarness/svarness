<script lang="ts">
	import {
		composer_box_height,
		composer_frame,
		composer_numbers_from,
		hidden_lines,
		set_draft,
	} from '@svarness/app/composer';
	import type { Theme } from '@svarness/presentation';
	import { getRenderer } from 'opentui-svelte';
	import type {
		LineNumberRenderable,
		PasteEvent,
		TextareaRenderable,
	} from 'opentui-svelte/core';
	import { untrack, type Snippet } from 'svelte';
	import { use_dimensions } from '../dimensions.ts';
	import Box from './box.svelte';
	import { composer_edits } from './composer-edit.ts';
	import { composer_highlights } from './composer-highlights.ts';

	let {
		theme,
		focused,
		active = focused,
		tint,
		language,
		label,
		placeholder,
		value,
		onchange,
		oncursor,
		onready,
		onsubmit,
		enter_newline = false,
		expanded = false,
		onpaste,
		children,
	}: {
		theme: Theme;
		focused: boolean;
		active?: boolean;
		tint?: string;
		language?: string;
		label: (hidden: ReturnType<typeof hidden_lines>) => string;
		placeholder: string;
		value?: string;
		onchange: (input: TextareaRenderable) => void;
		oncursor?: () => void;
		onready?: (input: TextareaRenderable) => void;
		onsubmit: () => void;
		enter_newline?: boolean;
		expanded?: boolean;
		onpaste?: (event: PasteEvent) => void;
		children?: Snippet<[string]>;
	} = $props();

	const dimensions = use_dimensions();
	const renderer = getRenderer();
	let input: TextareaRenderable | undefined;
	const edit = composer_edits();

	let rows = $state(1);
	let scroll = $state(0);

	let measured_width = 0;

	const height = $derived(
		Math.max(
			composer_box_height(dimensions.height, rows),
			expanded ? Math.floor((dimensions.height * 2) / 3) : 0,
		),
	);

	const hidden = $derived(
		hidden_lines(rows, height - composer_frame, scroll),
	);

	const title = $derived(label(hidden));

	function sync_value({
		renderable,
	}: {
		renderable: TextareaRenderable;
	}) {
		const next = value;

		if (next === undefined || next === renderable.plainText) return;
		untrack(() => set_draft(renderable, next));
	}

	const numbers = $derived(rows >= composer_numbers_from);

	function measure() {
		if (!input?.width) return;

		const measured = input.editorView.measureForDimensions(
			input.width,
			input.height,
		);

		measured_width = input.width;
		rows = measured?.lineCount ?? input.lineCount;
		scroll = Math.trunc(input.scrollY);
	}

	function follow_layout() {
		if (!input) return;

		if (input.width !== measured_width) {
			measure();

			return;
		}

		if (input.scrollY === scroll) return;

		scroll = Math.trunc(input.scrollY);
	}

	function changed() {
		measure();

		if (input) onchange(input);
	}
</script>

<Box
	border
	borderColor={tint ?? (active ? theme.accent : theme.border)}
	{title}
	titleColor={tint ?? theme.text}
	{height}
	paddingX={1}
>
	{@render children?.(title)}
	<line-number
		flexGrow={1}
		minHeight={0}
		fg={theme.muted}
		minWidth={0}
		paddingRight={numbers ? 1 : 0}
		{@attach (el) => {
			(el.renderable as LineNumberRenderable).showLineNumbers =
				numbers;
		}}
	>
		<textarea
			{focused}
			onContentChange={changed}
			onKeyDown={(key) => {
				if (input && edit(input, key, enter_newline))
					key.preventDefault();
			}}
			onCursorChange={oncursor}
			flexGrow={1}
			textColor={theme.text}
			focusedTextColor={theme.text}
			placeholderColor={theme.muted}
			cursorColor={tint ?? theme.accent}
			selectionBg={theme.accent}
			selectionFg={theme.background}
			{placeholder}
			keyBindings={[
				{ name: 'home', action: 'line-home' },
				{ name: 'end', action: 'line-end' },
				{ name: 'home', shift: true, action: 'select-line-home' },
				{ name: 'end', shift: true, action: 'select-line-end' },
				{ name: 'z', ctrl: true, shift: true, action: 'redo' },
				{
					name: 'return',
					action: enter_newline ? 'newline' : 'submit',
				},
				{ name: 'return', shift: true, action: 'newline' },
				{
					name: 'kpenter',
					action: enter_newline ? 'newline' : 'submit',
				},
				{ name: 'kpenter', shift: true, action: 'newline' },
			]}
			{onsubmit}
			onPaste={onpaste}
			{@attach sync_value}
			{@attach (el) =>
				composer_highlights(
					el.renderable,
					renderer.nativeScene,
					theme,
					language,
				)
			}
			{@attach (el) => {
				const field = el.renderable;

				input = field;
				field.onLifecyclePass = follow_layout;
				onready?.(field);
				measure();

				return () => {
					field.onLifecyclePass = null;
				};
			}}
		></textarea>
	</line-number>
</Box>
