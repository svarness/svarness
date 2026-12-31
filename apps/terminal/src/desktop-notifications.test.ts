import { Settings } from '@svarness/app/settings/settings.svelte';
import { test_services } from '@svarness/app/test/services';
import { Conversation } from '@svarness/core';
import { memory_writer } from '@svarness/core/testing';
import { until } from '@svarness/domain/testing';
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

	const settings = new Settings();
	settings.set('notification_detail', 'preview');
	const { renderer } = await render_app(chat, { settings });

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

test('alerts show turn facts and add live session names and the last answer only by choice', async () => {
	const settings = new Settings(undefined, '/home/private/shop');
	let name = 'Release';
	const services = test_services({ session_name: () => name });
	let now = Date.now();
	using _clock = vi.spyOn(Date, 'now').mockImplementation(() => now);

	const chat = new Conversation({
		writer: memory_writer().writer,
		model: {
			async reply({ on_change, on_event, on_round }) {
				await on_change!({ path: 'private.ts', contents: 'one' });
				await on_change!({ path: 'private.ts', contents: 'two' });
				on_event({ type: 'text', delta: 'Working' });
				on_round!([]);
				on_event({
					type: 'text',
					delta: 'Details.\n*Fixed* the `cart`.',
				});
				now += 65000;
			},
		},
		report: async () => 'Private report',
	});

	const { renderer } = await render_app(chat, { settings, services });

	const notify = vi
		.spyOn(renderer, 'triggerNotification')
		.mockReturnValue(true);

	renderer.emit('blur');
	await chat.send('private');
	settings.set('notification_detail', 'session');
	await chat.send('again');
	name = 'Checkout\nfix';
	settings.set('notification_detail', 'preview');
	await chat.send('more');
	const status = 'Reply ready · 1 file changed · 1m 5s';
	expect(notify.mock.calls).toEqual([
		[status, 'svarness'],
		[status, 'svarness · shop · Release'],
		[status + ': Fixed the cart.', 'svarness · shop · Checkout fix'],
	]);
});

test('previews shorten questions without splitting emoji and never show masked prompts', async () => {
	const settings = new Settings();
	settings.set('notification_detail', 'preview');
	const extensions = offline_extensions();
	const { questions } = extensions;
	const chat = new Conversation({ model: { async reply() {} } });

	const { renderer } = await render_app(chat, {
		settings,
		extensions,
	});

	const notify = vi
		.spyOn(renderer, 'triggerNotification')
		.mockReturnValue(true);

	renderer.emit('blur');

	const ask = {
		question: 'Private prompt',
		options: [],
		free_text: true,
		multiple: false,
	};

	const signal = new AbortController().signal;
	const secret = questions.ask({ ...ask, masked: true }, signal);
	questions.answer(questions.pending!.id, { kind: 'dismissed' });
	await secret;
	const prefix = 'Pick ' + '🐧'.repeat(115);

	const batch = questions.ask(
		[{ ...ask, question: 'Pick\u0007\n' + '🐧'.repeat(116) }, ask],
		signal,
	);

	questions.answer(questions.pending!.id, { kind: 'dismissed' });
	await batch;
	expect(notify.mock.calls).toEqual([
		['Input needed', 'svarness'],
		['Input needed · 2 questions: ' + prefix + '…', 'svarness'],
	]);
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
