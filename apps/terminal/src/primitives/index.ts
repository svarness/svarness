import { string_width } from '@svarness/app/string-width';
import type { ThemeColors } from '@svarness/presentation';
import { onKeyPress } from 'opentui-svelte';
import { use_chat_width } from '../dimensions.ts';
import type { BoxProps, KeyHandler } from './types.ts';

export { link_href } from '@svarness/app/transcript/link-href';
export { default as Box } from './box.svelte';
export { default as Image } from './image.svelte';
export { default as Input } from './input.svelte';
export { default as Link } from './link.svelte';
export { default as Pixels } from './pixels.svelte';
export { default as Scroll } from './scroll.svelte';
export { default as Span } from './span.svelte';
export { default as Text } from './text.svelte';
export type * from './types.ts';

export const text_width = (text: string) => string_width(text);

export const text_room = () => {
	const width = use_chat_width();

	return () => Math.max(10, width() - 5);
};

export const block_room = () => {
	const width = use_chat_width();

	return () => Math.max(10, width() - 1);
};

export const on_key = (handler: KeyHandler) =>
	onKeyPress((key) => {
		if (key.defaultPrevented) return;

		const typed =
			!key.ctrl && !key.meta && key.sequence.length === 1
				? key.sequence
				: undefined;

		const used = handler({
			name: key.name === 'kpenter' ? 'return' : key.name,
			ctrl: key.ctrl,
			shift: key.shift,
			alt: key.meta || key.option,
			...(typed !== undefined && typed >= ' ' && { text: typed }),
		});

		if (used) key.preventDefault();
	});

export const bordered_frame = (
	color: string,
	theme?: ThemeColors,
): BoxProps => ({
	border: ['left'],
	borderColor: color,
	backgroundColor: theme?.surface,
	paddingX: 1,
	flexShrink: 0,
});
