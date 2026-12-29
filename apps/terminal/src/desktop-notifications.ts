import type { Ask, Questions } from '@svarness/app/questions';
import type { AppServices } from '@svarness/app/services';
import type { Settings } from '@svarness/app/settings/settings.svelte';
import { transcript_lines, type Conversation } from '@svarness/core';
import type { ReplyEnd } from '@svarness/domain';
import { inline_plain } from '@svarness/markdown';
import { format_elapsed } from '@svarness/presentation';
import { getRenderer, onBlur, onFocus } from 'opentui-svelte';
import { onMount } from 'svelte';

const graphemes = new Intl.Segmenter();

function compact(text: string, limit: number) {
	const line = text
		.replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, ' ')
		.trim();

	let count = 0;

	for (const { index } of graphemes.segment(line)) {
		if (++count > limit) return line.slice(0, index).trimEnd() + '…';
	}

	return line;
}

function message(event: ReplyEnd | Ask, preview: boolean) {
	if ('items' in event) {
		const { items } = event;

		const label =
			items.length > 1
				? `Input needed · ${items.length} questions`
				: 'Input needed';

		const first = items[0];

		const question =
			preview &&
			first &&
			!first.masked &&
			compact(first.question, 120);

		return question ? `${label}: ${question}` : label;
	}

	const { status, elapsed_ms, changed_files, text } = event;

	const parts = [
		status === 'failed' ? 'Reply failed' : 'Reply ready',
	];

	if (changed_files)
		parts.push(
			`${changed_files} file${changed_files === 1 ? '' : 's'} changed`,
		);

	if (elapsed_ms >= 1000) parts.push(format_elapsed(elapsed_ms));

	const label = parts.join(' · ');

	if (!preview || status !== 'completed') return label;

	const last = transcript_lines(text).findLast(
		(line) => line.trim() && !/^\s*(::|```|~~~)/u.test(line),
	);

	const answer = last && compact(inline_plain(last), 120);

	return answer ? `${label}: ${answer}` : label;
}

export function use_notifications(
	app: () => {
		chat: Conversation;
		questions: Questions;
		settings: Settings;
		services?: Pick<AppServices, 'session_name'>;
	},
) {
	const renderer = getRenderer();
	let focused = true;
	onBlur(() => (focused = false));
	onFocus(() => (focused = true));

	onMount(() => {
		const { chat, questions, settings, services } = app();

		function notify(event: ReplyEnd | Ask) {
			const mode = settings.desktop_notifications;

			if (mode === 'off' || (mode === 'unfocused' && focused)) return;

			try {
				const detail = settings.notification_detail;
				const title = ['svarness'];

				if (detail === 'session' || detail === 'preview') {
					title.push(
						compact(settings.project, 32),
						compact(services?.session_name?.() ?? '', 48),
					);
				}

				renderer.triggerNotification(
					message(event, detail === 'preview'),
					title.filter(Boolean).join(' · '),
				);
			} catch {
				// An inactive terminal can reject the alert, not the reply or question.
			}
		}

		const stop_questions = questions.listen(() => {
			if (questions.pending) notify(questions.pending);
		});

		const stop_replies = chat.on_reply_end((event) => {
			if (
				event.status === 'failed' ||
				(event.status === 'completed' && !event.queued)
			)
				notify(event);
		});

		return () => {
			stop_questions();
			stop_replies();
		};
	});
}
