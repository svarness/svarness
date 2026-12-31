import type { HarnessApi, Mail } from '@svarness/domain/harness-api';
import * as v from 'valibot';
import { expect, test, vi } from 'vite-plus/test';
import { live_extension_session } from '../../test/extensions.ts';

const letter = (text: string): Mail => ({
	text,
	id: 'm1',
	from: 'one',
	to: 'two',
	kind: 'message',
	time: 0,
	deliveries: [{ recipient: text, outcome: 'queued' }],
});

test('session handles expire on switch, while each extension gets its own child scope on resume', async () => {
	const { slot, chat, services } = await live_extension_session();
	const owners: HarnessApi[] = [];

	for (const name of ['first', 'second']) {
		await slot.found.register((api) => {
			owners.push(api);
		}, name);
	}

	const [first, second] = owners;
	const signal = new AbortController().signal;
	const session = first.session(signal)!;
	const id = services.current_session();
	expect(session.identity()).toMatchObject({
		id,
		workspace: services.workspace,
	});
	const scope = first.conversations()!;
	expect(scope.current()).toBe(true);
	expect(second.conversations()).not.toBe(scope);
	await chat.send('save');
	services.new_session();
	expect(scope.current()).toBe(false);
	const receipt = vi.fn();
	scope.queue.deliver(
		letter('old'),
		'late message',
		undefined,
		receipt,
	);
	expect(receipt).toHaveBeenCalledWith('failed');
	expect(chat.queue.items).toHaveLength(0);
	expect(first.conversations()).not.toBe(scope);
	services.resume_session(id);
	expect(first.conversations()).toBe(scope);
	expect(() => session.identity()).toThrow();
	await slot.found.drain();
	expect(first.conversations()).toBeUndefined();
	expect(first.session(signal)).toBeUndefined();
});

test('offerings are usable in either load order and calls retain session hooks', async () => {
	const { slot, services } = await live_extension_session();
	let consumer!: HarnessApi;
	await slot.found.register((api) => {
		consumer = api;
	});
	const run = vi.fn(async () => ({ text: 'ok' }));
	await slot.found.register((api) => {
		api.register_tool({
			name: 'lookup',
			description: 'Lookup',
			parameters: { type: 'object' },
			run,
		});
		api.provide('lookup', () =>
			api.session(new AbortController().signal)!.call_tool('lookup'),
		);
	});

	const lookup = v.parse(
		v.function(),
		consumer.provided('lookup')[0],
	);

	await expect(lookup()).resolves.toBe('ok');
	consumer.on('tool_call', () => {
		services.new_session();
	});
	await expect(lookup()).rejects.toThrow();
	expect(run).toHaveBeenCalledOnce();
});

test('contributions disappear immediately and shutdown waits for async cleanup', async () => {
	const { slot } = await live_extension_session();
	const work = Promise.withResolvers<void>();
	const cleaned = vi.fn();
	await slot.found.register((api) => {
		api.register_notice(() => 'Working');
		api.register_footer(() => ({ text: 'Details', click() {} }));
		api.on('dispose', async () => {
			await work.promise;
			cleaned();
		});
	});
	expect(slot.found.notices).toMatchObject([{ text: 'Working' }]);
	expect(slot.found.footer?.text).toBe('Details');
	slot.found.dispose();
	expect(slot.found.notices).toEqual([]);
	expect(slot.found.footer).toBeUndefined();

	const done = slot.found
		.drain()
		.then(() => cleaned.mock.calls.length);

	await Promise.resolve();
	expect(cleaned).not.toHaveBeenCalled();
	work.resolve();
	expect(await done).toBe(1);
});

test('a failing display callback leaves other contributions usable', async () => {
	const { slot } = await live_extension_session();
	const notify = vi.fn();
	slot.notify = notify;

	const broken = () => {
		throw new Error('offline');
	};

	await slot.found.register((api) => {
		api.register_notice(broken);
		api.register_footer(broken);
	}, 'broken');
	await slot.found.register((api) => {
		api.register_notice(() => 'Ready');
		api.register_footer(() => ({ text: 'Open', click: broken }));
	}, 'working');
	expect(slot.found.notices).toMatchObject([{ text: 'Ready' }]);
	const item = slot.found.footer;
	expect(item?.text).toBe('Open');
	item?.click();
	await Promise.resolve();
	expect(notify).toHaveBeenCalledTimes(3);
});

test('same message IDs keep separate content and receipts across extensions', async () => {
	const { slot, chat, stores, services } =
		await live_extension_session();

	await chat.send('save');
	const mail = letter('legacy');
	stores.history.mailbox.save(
		services.workspace,
		services.current_session(),
		{ ...mail, id: 'm0' },
	);
	const clients: HarnessApi[] = [];

	for (const owner of ['a', 'b']) {
		await slot.found.register((api) => {
			clients.push(api);
		}, owner);
		const message = letter(owner);
		clients
			.at(-1)!
			.conversations()!
			.mail_history!.save(message, message.deliveries[0]);
	}

	const [first, second] = clients.map(
		(api) => api.conversations()!.mail_history!,
	);

	expect(first.load()).toEqual([letter('a')]);
	expect(second.load()).toEqual([letter('b')]);
});

test('shutdown waits for nested resources without a separate unload listener', async () => {
	const { slot } = await live_extension_session();
	let owner!: HarnessApi;
	await slot.found.register((api) => {
		owner = api;
	});
	const scope = owner.conversations()!;
	const work = Promise.withResolvers<void>();
	const cleaned = vi.fn();
	scope.create(
		{ name: 'child', task: 'test' },
		[],
		undefined,
		() => ({
			tools: [],
			async dispose() {
				await work.promise;
				cleaned();
			},
		}),
	);

	const drained = slot.found
		.drain()
		.then(() => cleaned.mock.calls.length);

	await new Promise<void>((resolve) => setImmediate(resolve));
	expect(scope.current()).toBe(false);
	work.resolve();
	expect(await drained).toBe(1);
});
