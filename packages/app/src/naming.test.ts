import type { ChatMessage } from '@svarness/domain';
import type { TitleSource } from '@svarness/store';
import { setImmediate } from 'node:timers/promises';
import { expect, test } from 'vite-plus/test';
import { create_namer } from './naming.ts';

const exchange: ChatMessage[] = [
	{ role: 'user', text: 'why is it slow' },
	{ role: 'assistant', text: 'the query is unbounded' },
];

function setup(source?: TitleSource) {
	const written: [string, string][] = [];
	const asked: AbortSignal[] = [];
	const answer = Promise.withResolvers<string | undefined>();
	const session = { id: 'one', enabled: true, can_name: true };

	const namer = create_namer({
		side: {
			get can_name() {
				return session.can_name;
			},
			name(_messages, signal) {
				asked.push(signal);

				return answer.promise;
			},
		},
		current: () => session.id,
		title: () => source && { source },
		write: (target, name) => written.push([target, name]),
		enabled: () => session.enabled,
	});

	return { namer, written, asked, session, answer };
}

test.each([undefined, 'derived'] as const)(
	'names the first exchange once with title source %s',
	async (source) => {
		const s = setup(source);
		s.namer.consider(exchange);
		s.namer.consider(exchange);
		s.answer.resolve('slow-query');
		await setImmediate();
		expect(s.written).toEqual([['one', 'slow-query']]);
		expect(s.asked).toHaveLength(1);
	},
);

test('a question alone, a pending follow-up and a later exchange cannot trigger naming', () => {
	const s = setup();
	s.namer.consider(exchange.slice(0, 1));

	const pending: ChatMessage[] = [
		...exchange,
		{ role: 'user', text: 'next' },
	];

	s.namer.consider(pending);
	s.namer.consider([...pending, { role: 'assistant', text: 'done' }]);
	expect(s.asked).toHaveLength(0);
});

test('a manual title prevents the request', () => {
	const s = setup('manual');
	s.namer.consider(exchange);
	expect(s.asked).toHaveLength(0);
});

test('an empty answer or a failure leaves the title alone without retrying', async () => {
	const empty = setup();
	const failing = setup();
	empty.namer.consider(exchange);
	failing.namer.consider(exchange);
	empty.answer.resolve(undefined);
	failing.answer.reject(new Error('provider down'));
	await setImmediate();

	for (const s of [empty, failing]) {
		expect(s.written).toEqual([]);
		s.namer.consider(exchange);
		expect(s.asked).toHaveLength(1);
	}
});

test('naming waits for both the setting and a capable model', () => {
	const { namer, asked, session } = setup();
	session.enabled = false;
	namer.consider(exchange);
	session.enabled = true;
	session.can_name = false;
	namer.consider(exchange);
	expect(asked).toHaveLength(0);
	session.can_name = true;
	namer.consider(exchange);
	expect(asked).toHaveLength(1);
});

test('a name that arrives in another session is dropped', async () => {
	const s = setup();
	s.namer.consider(exchange);
	s.session.id = 'two';
	s.answer.resolve('slow-query');
	await setImmediate();
	expect(s.asked).toHaveLength(1);
	expect(s.written).toEqual([]);
});

test('cancel aborts the request and ignores its late result', async () => {
	const s = setup();
	s.namer.consider(exchange);
	s.namer.cancel();
	expect(s.asked[0].aborted).toBe(true);
	s.answer.resolve('slow-query');
	await setImmediate();
	expect(s.written).toEqual([]);
});
