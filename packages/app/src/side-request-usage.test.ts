import type { ChatModel } from '@svarness/domain';
import { request_record, until } from '@svarness/domain/testing';
import { notice_text } from '@svarness/presentation';
import { setImmediate } from 'node:timers/promises';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { open_test_session } from './test/session.ts';
import { usage_notice } from './usage-text.ts';

const side_record = (cost_usd: number) =>
	request_record({ input_tokens: 40, output_tokens: 5, cost_usd });

const reply_record = { ...side_record(0.5), input_tokens: 1000 };

function answering(
	extra: Pick<ChatModel, 'name' | 'suggest'>,
	enabled?: () => boolean,
) {
	const { chat, session, close } = open_test_session(
		{
			async reply({ on_event }) {
				on_event({ type: 'text', delta: 'the query is unbounded' });
				on_event({ type: 'request', ...reply_record });
			},
			...extra,
		},
		enabled,
	);

	onTestFinished(close);

	return { chat, services: session.services };
}

test('a suggestion and a name are recorded in usage, apart from the turn', async () => {
	const { chat, services } = answering({
		async suggest({ record }) {
			record?.(side_record(0.01));

			return 'add an index';
		},
		async name({ record }) {
			record?.(side_record(0.02));

			return 'slow-query';
		},
	});

	await chat.send('why is it slow');
	await until(() => services.usage('session').side?.length === 2);
	const { totals, side } = services.usage('session');
	expect(totals.requests).toBe(1);
	expect(totals.input_tokens).toBe(1000 + 40 + 40);
	expect(totals.cost_usd).toBeCloseTo(0.53);
	expect(side?.map((k) => [k.kind, k.requests])).toEqual([
		['naming', 1],
		['suggestion', 1],
	]);
	expect(services.usage('workspace').side).toHaveLength(2);
	expect(chat.messages.at(-1)?.telemetry?.requests).toHaveLength(1);

	const text = notice_text(usage_notice(services));
	expect(text).toContain('1 turn  1 request  0 tool calls');
	expect(text).toContain('Side requests: naming x1 $0.02');
	expect(text).toContain('suggestion x1 $0.01');
});

test('the composer follows automatic and manual titles across turns and session switches', async () => {
	const { chat, services } = answering({
		name: async () => 'slow-query',
	});

	const name = () => services.session_name?.();
	expect(name()).toBe('');
	await chat.send('why is it slow');
	await until(() => services.session_title()?.source === 'auto');
	expect(name()).toBe('slow-query');
	await chat.send('and the second query');
	expect(services.session_title()).toEqual({
		title: 'slow-query',
		source: 'auto',
	});

	services.rename_session('mine');
	expect(name()).toBe('mine');
	await chat.send('one more');
	expect(services.session_title()).toEqual({
		title: 'mine',
		source: 'manual',
	});
	const [saved] = services.list_sessions();
	services.new_session();
	expect(name()).toBe('');
	services.resume_session(saved.id);
	expect(name()).toBe('mine');
});

test('a manual name set while the request runs is not overwritten', async () => {
	const started = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<string>();

	const { chat, services } = answering({
		name() {
			started.resolve();

			return gate.promise;
		},
	});

	await chat.send('why is it slow');
	await started.promise;
	services.rename_session('mine');
	gate.resolve('slow-query');
	await setImmediate();
	expect(services.session_title()?.title).toBe('mine');
});

test('a failed name leaves the derived title, with the failure still recorded', async () => {
	const { chat, services } = answering({
		async name({ record }) {
			record?.({ ...side_record(0), error: 'Request failed.' });
			throw new Error('provider down');
		},
	});

	await chat.send('why is it slow');
	await setImmediate();
	expect(services.session_title()).toEqual({
		title: 'why is it slow',
		source: 'derived',
	});
	expect(services.usage('session').side?.[0]).toMatchObject({
		kind: 'naming',
		requests: 1,
	});
});

test('enabling naming skips the resumed session and names the next new one', async () => {
	let enabled = false;
	const asked: string[] = [];

	const { chat, services } = answering(
		{
			async name({ messages }) {
				asked.push(messages[0].text);

				return 'slow-query';
			},
		},
		() => enabled,
	);

	await chat.send('why is it slow');
	await setImmediate();
	expect(asked).toEqual([]);
	expect(services.session_title()?.source).toBe('derived');
	const [saved] = services.list_sessions();
	enabled = true;
	services.new_session();
	services.resume_session(saved.id);
	await setImmediate();
	expect(asked).toEqual([]);
	expect(services.session_title()?.source).toBe('derived');

	services.new_session();
	await chat.send('new question');
	await until(() => services.session_title()?.source === 'auto');
	expect(asked).toEqual(['new question']);
});
