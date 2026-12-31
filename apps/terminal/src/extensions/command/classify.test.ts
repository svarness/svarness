import type { Provider } from '@svarness/ai';
import { builtin_models } from '@svarness/ai';
import { Settings } from '@svarness/app/settings/settings.svelte';
import type { ExtensionSession } from '@svarness/domain/harness-api';
import { expect, test, vi } from 'vite-plus/test';
import { live_extension_session } from '../../test/extensions.ts';
import { test_models } from '../../test/settings.ts';

const input = {
	state: { subject: 'Help?', tags: ['cli'] },
	questions: {
		help: {
			type: 'bool',
			instructions: 'Seeking help?',
			criteria: { true: 'Yes', false: 'No' },
		},
		area: {
			type: 'choice',
			instructions: 'Pick area',
			criteria: { app: 'CLI', web: 'Website' },
		},
		rank: {
			type: 'score',
			instructions: 'Rate urgency',
			criteria: ['Blocks work'],
		},
	},
} satisfies Parameters<ExtensionSession['classify']>[0];

const result = {
	provider: 'typesafe',
	model: 'jev-latest',
	api: 'typesafe-system-one',
	timestamp: 100,
	stopReason: 'stop',
	answers: {
		help: { type: 'bool', probability: 0.8 },
		area: {
			type: 'choice',
			choice: 'app',
			probabilities: { app: 1, web: 0 },
			confidence: 1,
		},
		rank: { type: 'score', score: 0.3, confidence: 0.9 },
	},
	usage: {
		input: 10,
		output: 2,
		totalTokens: 12,
		cacheRead: 0,
		cacheWrite: 0,
		cost: {
			input: 0.2,
			output: 0.05,
			cacheRead: 0,
			cacheWrite: 0,
			total: 0.25,
		},
	},
} as const;

async function setup() {
	const { slot, chat, stores, services } =
		await live_extension_session();

	const access = await test_models();
	const settings = new Settings();
	const provider = builtin_models().get_provider('typesafe')!;

	const classify = vi
		.fn<NonNullable<Provider['classify']>>()
		.mockResolvedValue(result);

	access.register({ ...provider, classify });
	vi.stubEnv('TYPESAFE_API_KEY', 'test-secret');
	slot.command_host!.access = access;
	slot.command_host!.settings = settings;
	let session!: ExtensionSession;
	await slot.found.register((api) => {
		api.register_command({
			name: 'classify',
			description: 'Ask questions',
			run(_, ctx) {
				session = ctx.session!;
			},
		});
	});
	await slot.run('classify', '');

	return { session, settings, classify, chat, stores, services };
}

test('extensions use the selected classifier and its credentials without a chat model or turn', async () => {
	const { session, settings, classify, services, chat } =
		await setup();

	await expect(session.classify(input)).resolves.toBeUndefined();
	settings.set('classifier', 'typesafe/missing');
	await expect(session.classify(input)).resolves.toBeUndefined();
	expect(classify).not.toHaveBeenCalled();
	expect(services.usage('session').side).toBeUndefined();

	settings.set('classifier', 'typesafe/jev-latest');
	settings.set('request_retries', '1');
	await expect(session.classify(input)).resolves.toEqual(
		result.answers,
	);
	expect(classify).toHaveBeenCalledWith(
		expect.objectContaining({ type: 'classifier', id: 'jev-latest' }),
		input,
		expect.objectContaining({ apiKey: 'test-secret', maxRetries: 1 }),
	);
	expect(chat.messages).toEqual([]);
	expect(services.usage('session', 'by_model')).toMatchObject({
		totals: { turns: 0, requests: 0, cost_usd: 0.25 },
		side: [
			{
				kind: 'classifier',
				requests: 1,
				input_tokens: 10,
				output_tokens: 2,
			},
		],
		models: [
			{ provider: 'typesafe', model: 'jev-latest', cost_usd: 0.25 },
		],
	});
});

test('unavailable provider returns no answer or private error', async () => {
	const { session, settings, classify, stores } = await setup();
	settings.set('classifier', 'typesafe/jev-latest');
	const record = vi.spyOn(stores.observability, 'record_side');
	classify.mockRejectedValueOnce(new Error('test-secret'));
	await expect(session.classify(input)).resolves.toBeUndefined();
	expect(record.mock.calls[0][3].error).toBe('Request failed.');
	vi.stubEnv('TYPESAFE_API_KEY', undefined);
	await expect(session.classify(input)).resolves.toBeUndefined();
	expect(classify).toHaveBeenCalledOnce();
});

test.each(['caller', 'session'])(
	'%s cancellation discards late answers but charges the originating session',
	async (cause) => {
		const { session, settings, classify, services, stores } =
			await setup();

		settings.set('classifier', 'typesafe/jev-latest');
		const id = services.current_session();
		const cancel = new AbortController();
		const started = Promise.withResolvers<AbortSignal>();
		const finish = Promise.withResolvers<typeof result>();
		classify.mockImplementationOnce((_model, _context, options) => {
			started.resolve(options.signal!);

			return finish.promise;
		});

		const pending = session.classify({
			...input,
			signal: cancel.signal,
		});

		const signal = await started.promise;

		if (cause === 'caller') cancel.abort();
		else services.new_session();
		expect(signal.aborted).toBe(true);
		finish.resolve(result);
		await expect(pending).resolves.toBeUndefined();
		expect(
			stores.observability.usage(services.workspace, id).totals
				.cost_usd,
		).toBe(0.25);

		if (cause === 'session') {
			expect(services.usage('session').side).toBeUndefined();
			await expect(session.classify(input)).resolves.toBeUndefined();
			expect(classify).toHaveBeenCalledOnce();
		}
	},
);
