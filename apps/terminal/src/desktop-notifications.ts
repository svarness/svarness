import type { Questions } from '@svarness/app/questions';
import type { Settings } from '@svarness/app/settings/settings.svelte';
import type { Conversation } from '@svarness/core';
import { getRenderer, onBlur, onFocus } from 'opentui-svelte';
import { onMount } from 'svelte';

export function use_notifications(
	app: () => {
		chat: Conversation;
		questions: Questions;
		settings: Settings;
	},
) {
	const renderer = getRenderer();
	let focused = true;
	onBlur(() => (focused = false));
	onFocus(() => (focused = true));

	onMount(() => {
		const { chat, questions, settings } = app();

		function notify(message: string) {
			const mode = settings.desktop_notifications;

			if (mode === 'off' || (mode === 'unfocused' && focused)) return;

			try {
				renderer.triggerNotification(message, 'svarness');
			} catch {
				// An inactive terminal can reject the alert, not the reply or question.
			}
		}

		const stop_questions = questions.listen(() => {
			if (questions.pending) notify('Input needed');
		});

		const stop_replies = chat.on_reply_end(({ status, queued }) => {
			if (status === 'failed') notify('Reply failed');
			else if (status === 'completed' && !queued)
				notify('Reply ready');
		});

		return () => {
			stop_questions();
			stop_replies();
		};
	});
}
