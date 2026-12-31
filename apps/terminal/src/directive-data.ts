import { now } from '@svarness/app/clock.svelte';
import type { AppServices } from '@svarness/app/services';
import {
	remote_images,
	show_images,
	type ImageDisplaySettings,
} from '@svarness/app/settings/image-fields';
import type { Conversation } from '@svarness/core';
import { provide_image_host } from './primitives/image-host.ts';
import {
	set_directive_data,
	set_ui_preferences,
} from './ui/context.ts';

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
