import { Settings } from '@svarness/app/settings/settings.svelte';
import { Conversation } from '@svarness/core';
import { until } from '@svarness/test-support';
import { expect, test, vi } from 'vite-plus/test';
import { offline_extensions } from './extensions/index.ts';
import { render_app } from './test/app.ts';

test('desktop alerts follow terminal focus and the live F2 choice, independently of tab titles', async () => {
	const settings = new Settings();
	settings.set('tab_title', 'off');
	const chat = new Conversation({ model: { async reply() {} } });
	const { renderer } = await render_app(chat, { settings });

	const notify = vi
		.spyOn(renderer, 'triggerNotification')
		.mockReturnValue(true);

	await chat.send('focused');
	renderer.emit('blur');
	expect(notify).not.toHaveBeenCalled();
	await chat.send('away');
	expect(notify.mock.calls).toEqual([['Reply ready', 'svarness']]);
	renderer.emit('focus');
	await chat.send('back');
	expect(notify).toHaveBeenCalledTimes(1);
	settings.set('desktop_notifications', 'always');
	await chat.send('focused again');
	expect(notify).toHaveBeenCalledTimes(2);
	settings.set('desktop_notifications', 'off');
	renderer.emit('blur');
	await chat.send('away again');
	expect(notify).toHaveBeenCalledTimes(2);
});

test('a stopped reply stays quiet and a failed reply alerts without the error text', async () => {
	const chat = new Conversation({
		model: {
			async reply() {
				throw new Error('Private error');
			},
		},
	});

	const { renderer } = await render_app(chat);

	const notify = vi
		.spyOn(renderer, 'triggerNotification')
		.mockReturnValue(true);

	renderer.emit('blur');
	const sent = chat.send('stop');
	chat.stop();
	await sent;
	expect(notify).not.toHaveBeenCalled();
	await chat.send('retry');
	expect(notify.mock.calls).toEqual([['Reply failed', 'svarness']]);
});

test('a question alerts once, then only the final queued reply alerts', async () => {
	const extensions = offline_extensions();
	const { questions } = extensions;

	const chat = new Conversation({
		model: {
			async reply({ messages, signal }) {
				if (messages.at(-1)?.text !== 'first') return;
				await questions.ask(
					{
						question: 'Private question',
						options: [],
						free_text: true,
						multiple: false,
					},
					signal,
				);
			},
		},
	});

	const { renderer } = await render_app(chat, { extensions });

	const notify = vi
		.spyOn(renderer, 'triggerNotification')
		.mockImplementation(() => {
			throw new Error('Terminal inactive');
		});

	renderer.emit('blur');
	const first = chat.send('first');
	expect(notify.mock.calls).toEqual([['Input needed', 'svarness']]);
	chat.enqueue('next');
	questions.answer(questions.pending!.id, { kind: 'dismissed' });
	await first;
	expect(notify).toHaveBeenCalledTimes(1);
	await until(
		() => chat.queue.items.length === 0 && chat.phase === 'idle',
	);
	expect(notify.mock.calls).toEqual([
		['Input needed', 'svarness'],
		['Reply ready', 'svarness'],
	]);
});
