import type { ImageArea } from '@svarness/domain';
import type {
	ViewEdge,
	ViewNode,
} from '@svarness/domain/harness-api';
import type { Keystroke } from '@svarness/presentation';
import type { Snippet } from 'svelte';

export type Side = ViewEdge;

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

export type ImageProps = Pick<
	Extract<ViewNode, { type: 'image' }>,
	'source' | 'alt'
> & {
	area: ImageArea;
	directory?: string;
	width: number;
	max_height?: number;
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
