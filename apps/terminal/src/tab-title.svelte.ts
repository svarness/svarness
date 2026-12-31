import type { AppServices } from '@svarness/app/services';
import type { Settings } from '@svarness/app/settings/settings.svelte';
import type { Conversation } from '@svarness/core';
import { tab_state, tab_title } from '@svarness/presentation';
import { getRenderer } from 'opentui-svelte';
import type { MountedExtensions } from './extensions/index.ts';
import { ticker, ui_preferences } from './ui/context.ts';

type Chat = Pick<Conversation, 'phase'>;

export function app_tab_state(
	chat: Chat,
	extensions: Pick<MountedExtensions, 'waiting'>,
	busy: string,
) {
	return tab_state(
		chat.phase !== 'idle' || !!busy,
		extensions.waiting,
	);
}

/** Owned by a queued view, visible only while its panel is current. */
export class ViewTab {
	title = $state<string>();
}

type App = {
	view?: ViewTab;
	chat: Chat;
	settings: Pick<
		Settings,
		'tab_title' | 'title_spinner' | 'spinner_speed' | 'project'
	>;
	services?: Pick<AppServices, 'session_name'>;
	mounted: Pick<MountedExtensions, 'waiting'>;
	busy: string;
};

export function sync_tab_title(app: () => App) {
	const renderer = getRenderer();
	const { reduced_motion } = ui_preferences();

	const set = (title: string) => {
		try {
			renderer.setTerminalTitle(title);
		} catch {}
	};

	const tick = $derived(ticker(Number(app().settings.spinner_speed)));
	const on = $derived(app().settings.tab_title === 'on');

	$effect(() => {
		if (on) return () => set('');
	});

	$effect(() => {
		if (!on) return;
		const { chat, settings, services, mounted, busy, view } = app();
		// A command awaiting its view is not background work.
		const state = app_tab_state(chat, mounted, view ? '' : busy);

		set(
			tab_title({
				state,
				tick,
				reduced_motion: reduced_motion(),
				spinner: settings.title_spinner,
				name: view?.title ?? services?.session_name?.() ?? '',
				project: settings.project,
			}),
		);
	});
}
