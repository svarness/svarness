import type { ImageArea } from '@svarness/domain';
import type { MarkdownNode } from '@svarness/markdown';
import type { CodeColors, ThemeColors } from '@svarness/presentation';
import { createContext } from 'svelte';

export * from './directives/data.ts';
export * from './reply/parts.ts';
export { ticker } from './ticker.ts';

export const [block_theme, set_block_theme] =
	createContext<() => ThemeColors>();

export const prompt_id = (index: number) => `prompt-${index}`;

export type DirectiveProps = {
	node: MarkdownNode;
	theme: CodeColors;
	streaming?: boolean;
	area?: ImageArea;
	directory?: string;
};

export type UiPreferences = {
	reduced_motion: () => boolean;
	show_images: (area: ImageArea) => boolean;
};

const default_preferences: UiPreferences = {
	reduced_motion: () => false,
	show_images: () => true,
};

const [read_preferences, set_ui_preferences, has_preferences] =
	createContext<UiPreferences>();

export { set_ui_preferences };

export const ui_preferences = (): UiPreferences =>
	has_preferences() ? read_preferences() : default_preferences;
