<script lang="ts">
	import { error_text } from '@svarness/core';
	import { default_role, save_role } from '@svarness/model';
	import { shortcuts, type Theme } from '@svarness/presentation';
	import Hints from '@svarness/ui/key-hints.svelte';
	import { onKeyPress } from 'opentui-svelte';
	import type { TextareaRenderable } from 'opentui-svelte/core';
	import Box from './primitives/box.svelte';
	import Text from './primitives/text.svelte';

	let {
		path,
		contents,
		theme,
		onclose,
	}: {
		path: string;
		contents?: string;
		theme: Theme;
		onclose: () => void;
	} = $props();

	let editor: TextareaRenderable;
	let error = $state('');

	onKeyPress((key) => {
		if (key.name === 'escape') onclose();
		else if (key.ctrl && key.name === 's') {
			try {
				save_role(path, editor.plainText, contents === undefined);
				onclose();
			} catch (e) {
				error = error_text(e);
			}
		} else return;
		key.preventDefault();
	});
</script>

<Box
	title="Settings › Personal role"
	border
	borderColor={theme.accent}
	titleColor={theme.accent}
	backgroundColor={theme.surface}
	paddingX={1}
	width="100%"
>
	<Text fg={theme.muted} content={path} />
	<textarea
		focused
		height={6}
		initialValue={contents ?? default_role}
		backgroundColor={theme.surface}
		focusedBackgroundColor={theme.surface}
		textColor={theme.text}
		focusedTextColor={theme.text}
		cursorColor={theme.accent}
		keyBindings={[{ name: 'a', ctrl: true, action: 'select-all' }]}
		{@attach (el) => {
			editor = el.renderable;
		}}
	></textarea>
	{#if error}<Text fg={theme.danger} content={error} />{/if}
	<Hints
		{theme}
		hints={shortcuts(
			contents === undefined && ['', 'Create role.md?'],
			['^S', contents === undefined ? 'create' : 'save'],
			['Esc', 'cancel'],
		)}
	/>
</Box>
