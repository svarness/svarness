import { tick } from '@svarness/domain/testing';
import type { SavedTrust, TrustStore } from '@svarness/model';
import { expect, test } from 'vite-plus/test';
import { Questions } from './questions.ts';
import { ProjectTrust, trust_command } from './trust.ts';

function memory_store(saved: Record<string, boolean> = {}) {
	const store: TrustStore & { data: Record<string, boolean> } = {
		data: saved,
		saved(cwd): SavedTrust | undefined {
			const trusted = store.data[cwd];

			return trusted === undefined
				? undefined
				: { path: cwd, trusted };
		},
		save(path, trusted) {
			if (trusted === null) delete store.data[path];
			else store.data[path] = trusted;
		},
	};

	return store;
}

function trust_with(
	options: {
		saved?: Record<string, boolean>;
		override?: boolean;
		setting?: string;
	} = {},
) {
	const questions = new Questions();
	const store = memory_store(options.saved);

	const trust = new ProjectTrust({
		cwd: '/code/app',
		store,
		questions,
		override: options.override,
		setting: () => options.setting ?? 'ask',
	});

	return { trust, questions, store };
}

function answer(questions: Questions, label: string) {
	const ask = questions.pending!;

	const option = ask.items[0].options.find((o) =>
		o.label.startsWith(label),
	)!;

	questions.answer(ask.id, {
		kind: 'answered',
		picked: [option.label],
	});
}

function other_question(questions: Questions) {
	return questions.ask(
		{
			question: 'model?',
			options: [{ label: 'a' }],
			multiple: false,
			free_text: false,
		},
		new AbortController().signal,
	);
}

test('the setting decides when nothing is saved; a saved decision wins', () => {
	expect(trust_with().trust.trusted()).toBeUndefined();
	expect(trust_with({ setting: 'always' }).trust.trusted()).toBe(
		true,
	);
	expect(trust_with({ setting: 'never' }).trust.trusted()).toBe(
		false,
	);
	expect(
		trust_with({
			setting: 'always',
			saved: { '/code/app': false },
		}).trust.trusted(),
	).toBe(false);
	expect(
		trust_with({
			override: true,
			saved: { '/code/app': false },
		}).trust.trusted(),
	).toBe(true);
});

test('asks once when undecided; the answer is saved and announced', async () => {
	const { trust, questions, store } = trust_with();
	let changes = 0;
	trust.listen(() => changes++);

	expect(trust.ask('x adds servers.')).toBe(true);
	expect(questions.pending?.items[0].question).toBe(
		'Trust this folder? x adds servers.',
	);
	expect(
		questions.pending?.items[0].options.map((o) => o.label),
	).toEqual([
		'Trust',
		'Trust the parent folder',
		'Trust this session only',
		'Do not trust',
	]);

	trust.ask('x adds servers.');
	answer(questions, 'Trust the parent');
	await tick();

	expect(trust.trusted()).toBe(true);
	expect(store.data).toEqual({ '/code': true });
	expect(changes).toBe(1);

	trust.ask('x adds servers.');
	expect(questions.pending).toBeUndefined();
});

test('a dismissed question is not trusted for this session and not saved', async () => {
	const { trust, questions, store } = trust_with();

	trust.ask();
	questions.answer(questions.pending!.id, { kind: 'dismissed' });
	await tick();

	expect(trust.trusted()).toBe(false);
	expect(store.data).toEqual({});
});

test.each([
	[{ override: false }, false],
	[{ saved: { '/code/app': false }, setting: 'always' }, false],
	[{ setting: 'always' }, true],
] as const)(
	'allow uses the existing decision for %j without asking',
	async (options, expected) => {
		const { trust, questions } = trust_with(options);

		const allowed = trust.allow(
			'Run checks.',
			new AbortController().signal,
		);

		expect(questions.pending).toBeUndefined();
		expect(await allowed).toBe(expected);
	},
);

test('allow waits behind another question and remembers a session-only answer', async () => {
	const { trust, questions, store } = trust_with();
	const { signal } = new AbortController();
	const first = other_question(questions);
	const allowed = trust.allow('Run checks.', signal);

	answer(questions, 'a');
	await first;
	expect(questions.pending?.items[0].question).toBe(
		'Trust this folder? Run checks.',
	);
	answer(questions, 'Trust this session');
	expect(await allowed).toBe(true);
	expect(store.data).toEqual({});
	expect(await trust.allow('Run again.', signal)).toBe(true);
});

test('allow shares an existing trust question without cancelling it when a waiter stops', async () => {
	const { trust, questions } = trust_with();
	const stop = new AbortController();
	trust.ask();
	const pending = questions.pending;
	const stopped = trust.allow('Run checks.', stop.signal);

	const allowed = trust.allow(
		'Run checks.',
		new AbortController().signal,
	);

	stop.abort();
	expect(await stopped).toBe(false);
	expect(questions.pending).toBe(pending);
	answer(questions, 'Trust');
	expect(await allowed).toBe(true);
	expect(questions.pending).toBeUndefined();
});

test('stopping the turn cancels its own trust question without deciding', async () => {
	const { trust, questions, store } = trust_with();
	const stop = new AbortController();
	const allowed = trust.allow('Run checks.', stop.signal);
	expect(questions.pending).toBeDefined();
	stop.abort();

	expect(await allowed).toBe(false);
	expect(questions.pending).toBeUndefined();
	expect(trust.trusted()).toBeUndefined();
	expect(store.data).toEqual({});

	const retry = trust.allow('Retry.', new AbortController().signal);
	answer(questions, 'Do not trust');
	expect(await retry).toBe(false);
	expect(store.data).toEqual({ '/code/app': false });
});

test('/trust asks again even when decided, and waits for another question', async () => {
	const { trust, questions, store } = trust_with({
		saved: { '/code/app': true },
	});

	expect(trust_command(trust)).toBe(
		'This folder is trusted (saved for /code/app). Choose in the question below.',
	);
	answer(questions, 'Do not trust');
	await tick();
	expect(store.data).toEqual({ '/code/app': false });
	expect(trust.trusted()).toBe(false);

	void other_question(questions);
	expect(trust_command(trust)).toContain(
		'Answer the waiting question first',
	);
	expect(trust_command(undefined)).toBe(
		'Project trust applies to a live session.',
	);
});
