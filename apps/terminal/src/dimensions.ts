import { TerminalDimensions } from 'opentui-svelte';
import { getContext, setContext } from 'svelte';

const pin_space = Symbol('pin-space');

export const use_dimensions = () => new TerminalDimensions();

export function reserve_pin_space(width: () => number) {
	setContext(pin_space, width);
}

export function use_chat_width() {
	const dimensions = use_dimensions();
	const reserved = getContext<(() => number) | undefined>(pin_space);

	return () => dimensions.width - 4 - (reserved?.() ?? 0);
}

export const composer_gap = (height: number) =>
	height >= 24 ? 1 : 0;
