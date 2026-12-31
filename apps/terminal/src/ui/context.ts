import { now } from '@svarness/app/clock.svelte';
import type { AppServices } from '@svarness/app/services';
import {
	remote_images,
	show_images,
	type ImageDisplaySettings,
} from '@svarness/app/settings/fields';
import type { Conversation } from '@svarness/core';
import type {
	ImageArea,
	UsageScope,
	UsageSummary,
} from '@svarness/domain';
import type { MarkdownNode } from '@svarness/markdown';
import type {
	CodeColors,
	ShownTotals,
	ThemeColors,
} from '@svarness/presentation';
import { createContext } from 'svelte';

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

export type UsageData = Pick<UsageSummary, 'active'> & {
	totals: ShownTotals;
};

export type DirectiveData = {
	badge_style?(): string;
	usage?(scope: UsageScope): UsageData;
	revision?(): number | undefined;
	now?(): number;
};

const [read_directive_data, set_directive_data, has_directive_data] =
	createContext<DirectiveData>();

export { set_directive_data };

export const directive_data = (): DirectiveData =>
	has_directive_data() ? read_directive_data() : {};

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

export type ImageHost = {
	remote(): 'auto' | 'click' | 'off';
	read(
		path: string,
		signal: AbortSignal,
	): ReturnType<AppServices['read_image_preview']> | undefined;
};

export const [image_host, provide_image_host, has_image_host] =
	createContext<ImageHost>();

export function provide_ui_contexts(
	app: () => {
		chat: Pick<Conversation, 'phase' | 'messages'>;
		services: AppServices | undefined;
		settings: ImageDisplaySettings & {
			reduce_motion: string;
			badge_style: string;
		};
	},
) {
	set_ui_preferences({
		reduced_motion: () => app().settings.reduce_motion === 'on',
		show_images: (area) => show_images(app().settings, area),
	});

	provide_image_host({
		remote: () => remote_images(app().settings),
		read: (path, signal) =>
			app().services?.read_image_preview(path, signal),
	});

	set_directive_data({
		badge_style: () => app().settings.badge_style,
		usage(scope) {
			const current = app().services;

			if (!current) throw new Error('Usage history unavailable.');

			return current.usage(scope, 'totals');
		},
		now,
		revision: () => {
			const { chat } = app();

			return chat.phase === 'idle' ? chat.messages.length : undefined;
		},
	});
}
