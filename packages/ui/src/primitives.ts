import type { ImageArea } from '@svarness/domain';
import type {
	ViewEdge,
	ViewNode,
} from '@svarness/domain/harness-api';
import type { MarkdownNode } from '@svarness/markdown';
import type {
	CodeColors,
	Keystroke,
	ThemeColors,
} from '@svarness/presentation';
import { createContext, type Component, type Snippet } from 'svelte';

export * from './directives/data.ts';

export * from './reply/parts.ts';

export const [block_theme, set_block_theme] =
	createContext<() => ThemeColors>();

export { ticker } from './ticker.ts';

export type Side = ViewEdge;

export const prompt_id = (index: number) => `prompt-${index}`;

export type BoxProps = {
	id?: string;
	flexDirection?: 'row' | 'column';
	gap?: number;
	padding?: number;
	paddingX?: number;
	paddingY?: number;
	paddingLeft?: number;
	margin?: number;
	marginTop?: number;
	marginLeft?: number;
	border?: boolean | readonly Side[];
	borderColor?: string;
	title?: string;
	titleColor?: string;
	backgroundColor?: string;
	width?: number | `${number}%`;
	max_width?: number | `${number}%`;
	overflow?: 'hidden';
	on_height?: (height: number) => void;
	height?: number | `${number}%`;
	flexGrow?: number;
	flexShrink?: number;
	flexBasis?: number | 'auto';
	minWidth?: number;
	minHeight?: number;
	alignItems?: 'flex-start' | 'center' | 'flex-end';
	justifyContent?:
		| 'flex-start'
		| 'center'
		| 'flex-end'
		| 'space-between';
	onclick?: () => void;
	ontextclick?: () => void;
	children?: Snippet;
};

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

export type TextProps = {
	fg?: string;
	bg?: string;
	bold?: boolean;
	italic?: boolean;
	pre?: boolean;
	wrap?: boolean;
	selectable?: boolean;
	onhover?: (hovered: boolean) => void;
	onclick?: () => void;
	content?: string;
	children?: Snippet;
};

export type SpanProps = {
	fg?: string;
	bg?: string;
	bold?: boolean;
	italic?: boolean;
	strike?: boolean;
	children?: Snippet;
};

export type LinkProps = {
	href: string;
	fg?: string;
	children?: Snippet;
};

export type DirectiveProps = {
	node: MarkdownNode;
	theme: CodeColors;
	streaming?: boolean;
	area?: ImageArea;
	directory?: string;
};

export type ImageProps = Pick<
	Extract<ViewNode, { type: 'image' }>,
	'source' | 'alt'
> & {
	area: ImageArea;
	directory?: string;
	width: number;
	maxHeight?: number;
};

export type PixelSource = {
	size: {
		columns: number;
		rows: number;
		width: number;
		height: number;
	};
	render(): Uint8Array;
	frame: number;
	step(seconds: number): void;
	done: boolean;
	stir?(x: number, y: number): void;
};

export type PixelsProps = {
	source: (cell: {
		width: number;
		height: number;
	}) => PixelSource | undefined;
	animate: boolean;
	more?: boolean;
	ontick?: (seconds: number) => void;
};

export type ScrollProps = {
	focused?: boolean;
	width?: number | `${number}%`;
	height?: number | `${number}%`;
	flexGrow?: number;
	flexShrink?: number;
	marginLeft?: number;
	scrollbar?: { thumb: string; track: string };
	children?: Snippet;
};

export type InputProps = {
	value: string;
	oninput: (value: string) => void;
	onsubmit?: () => void;
	placeholder?: string;
	max_length?: number;
	masked?: boolean;
	focused?: boolean;
	fg?: string;
	bg?: string;
	placeholder_color?: string;
	cursor_color?: string;
};

export type KeyHandler = (key: Keystroke) => boolean | void;

export type Primitives = {
	Box: Component<BoxProps>;
	Text: Component<TextProps>;
	Span: Component<SpanProps>;
	Link: Component<LinkProps>;
	View: Component<{ index: number; theme: CodeColors }>;
	Image: Component<ImageProps>;
	show_images(area: ImageArea): boolean;
	Pixels: Component<PixelsProps>;
	Scroll: Component<ScrollProps>;
	Input: Component<InputProps>;
	reduced_motion(): boolean;
	text_width(text: string): number;
	link_href(href: string, kind?: 'path', directory?: string): string;
	text_room(): () => number;
	block_room(): () => number;
	on_key(handler: KeyHandler): void;
};

const [read_primitives, set_primitives, has_primitives] =
	createContext<Primitives>();

export { set_primitives };

export function get_primitives(
	fallback?: () => Primitives,
): Primitives {
	const primitives = has_primitives() ? read_primitives() : undefined;

	if (!primitives && fallback) return set_primitives(fallback());

	if (!primitives)
		throw new Error(
			'@svarness/ui: no primitives; call set_primitives in the app first.',
		);

	return primitives;
}
