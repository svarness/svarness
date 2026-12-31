<script lang="ts">
	import {
		edit_secret,
		paste_secret,
	} from '@svarness/app/secret-entry';
	import { mask } from '@svarness/model/secrets';
	import { onKeyPress, onPaste } from 'opentui-svelte';
	import type { InputProps } from './types.ts';

	let {
		value,
		oninput,
		onsubmit,
		placeholder,
		max_length,
		masked,
		focused,
		fg,
		bg,
		placeholder_color,
		cursor_color,
	}: InputProps = $props();

	onKeyPress((key) => {
		if (!masked || !focused) return;

		if (key.name === 'return' || key.name === 'kpenter') {
			onsubmit?.();
			key.preventDefault();

			return;
		}

		const next = edit_secret(value, key);

		if (next !== undefined) {
			oninput(next);
			key.preventDefault();
		}
	});

	onPaste((event) => {
		if (!masked || !focused) return;

		oninput(paste_secret(value, event.bytes));
		event.preventDefault();
	});
</script>

{#if masked}
	<text
		fg={value ? fg : placeholder_color}
		{bg}
		content={'› ' + (value ? mask(value) : (placeholder ?? ''))}
	></text>
{:else}
	<input
		{focused}
		{value}
		{placeholder}
		maxLength={max_length}
		onInput={oninput}
		onSubmit={onsubmit ? () => onsubmit() : undefined}
		textColor={fg}
		focusedTextColor={fg}
		backgroundColor={bg}
		focusedBackgroundColor={bg}
		placeholderColor={placeholder_color}
		cursorColor={cursor_color}
	/>
{/if}
