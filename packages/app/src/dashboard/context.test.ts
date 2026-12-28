import type { ChatMessage } from '@svarness/domain';
import { request_record } from '@svarness/domain/testing';
import { redact_text } from '@svarness/local';
import { expect, test } from 'vite-plus/test';
import { dashboard_context } from './context.ts';
import { SessionModel } from '../settings/session-model.svelte.ts';
import { test_stores } from '../test/stores.ts';

const secret = 'unique-credential-value';
const saved = { workspace: '/another', session_id: 'older' };

const request = request_record({
	provider: 'example',
	model: 'model-a',
	started_at: 100,
	ended_at: 110,
	input_tokens: 100,
	cache_read_tokens: 200,
	cache_write_tokens: 50,
	output_tokens: 700,
	context_window: 1_000,
});

function fixture(override?: SessionModel['override']) {
	const stores = test_stores({
		redact: (text) => redact_text(text, [secret]).text,
	});

	const session_model = new SessionModel(undefined, override);
	session_model.select({ model: 'current-model', thinking: 'high' });

	const messages: ChatMessage[] = [
		{ role: 'user', text: 'current question' },
	];

	return {
		messages,
		session_model,
		history: stores.history,
		log: stores.observability,
		read: (session = 'current') =>
			dashboard_context(
				{ messages },
				{ ...stores, session_model },
				'/current',
				'current',
				session,
			),
	};
}

test('the unsaved session uses live usage and redacts before cutting both the title and prompt', () => {
	const { messages, read } = fixture();
	messages[0].text = `${'a'.repeat(72)} ${secret} ${'b'.repeat(7_884)} ${secret} unseen`;
	messages.push({
		role: 'assistant',
		text: 'reply',
		thinking: { text: 'hidden', started_at: 99 },
		telemetry: { requests: [request], tools: [] },
	});

	const info = read();
	expect(info).toMatchObject({
		workspace: '/current',
		model: 'current-model',
		reasoning: 'high',
		used: 350,
		window: 1_000,
		percent: 35,
		timestamp: 110,
		truncated: true,
	});
	expect(info?.prompt).toHaveLength(8_000);
	expect(info?.prompt).toContain('[REDACTED:Known Secret]');
	expect(JSON.stringify(info)).not.toMatch(
		/unique|unseen|reply|hidden/,
	);
});

test('live and saved sessions show supported thinking without applying the live override to history', () => {
	const { session_model, read, log, history } = fixture({
		provider: 'live',
		model: 'reasoner',
	});

	session_model.catalog = {
		provider_name: (name) => name,
		model: (_, id) => ({
			thinking: id === 'reasoner' ? ['high'] : [],
		}),
	};
	session_model.select({ thinking: 'off' });
	expect(read()?.reasoning).toBe('high');
	log.record(saved, 0, { type: 'request', ...request });
	history.selection.save(saved.workspace, saved.session_id, {
		provider: 'other',
		model: 'plain',
		thinking: 'high',
	});
	expect(read(saved.session_id)?.reasoning).toBe('off');
});

test('an older session uses its own workspace, saved selection, first user text and latest successful request', () => {
	const override = { provider: 'live', model: 'override' };
	const { history, log, read } = fixture(override);
	expect(read()).toMatchObject({ ...override, reasoning: 'high' });
	const { workspace, session_id } = saved;
	history.save(workspace, session_id, [
		{ role: 'user', text: `proofread ${secret}` },
		{
			role: 'assistant',
			text: 'private reply',
			thinking: { text: 'private thoughts', started_at: 10 },
		},
		{ role: 'user', text: 'private follow-up' },
	]);
	history.selection.save(workspace, session_id, {
		provider: 'test',
		model: 'saved-model',
		thinking: 'low',
	});
	history.set_title(workspace, session_id, `Draft ${secret}`);
	log.record(saved, 0, { type: 'request', ...request });
	log.record(saved, 1, {
		type: 'request',
		...request,
		ended_at: 150,
		input_tokens: 450,
		error: 'failed',
	});

	const info = read(session_id);
	expect(info).toMatchObject({
		workspace,
		title: 'Draft [REDACTED:Known Secret]',
		provider: 'test',
		model: 'saved-model',
		reasoning: 'low',
		prompt: 'proofread [REDACTED:Known Secret]',
		used: 350,
		percent: 35,
		window: 1_000,
		timestamp: 110,
	});
	expect(JSON.stringify(info)).not.toMatch(/unique|private|current/);
	expect(history.load(workspace, session_id)?.[0].text).toContain(
		secret,
	);
});

test('a newer saved compaction supersedes request usage without sharing the summary', () => {
	const { history, log, read } = fixture();
	log.record(saved, 0, { type: 'request', ...request });
	history.save(saved.workspace, saved.session_id, [
		{ role: 'user', text: 'initial' },
		{
			role: 'user',
			text: 'next',
			compaction: {
				summary: 'private',
				turns: 1,
				files: [],
				widgets: [],
				skills: [],
				tokens_before: 350,
				tokens_after: 125,
				created_at: 200,
			},
		},
	]);
	const info = read(saved.session_id);
	expect(info).toMatchObject({
		estimated: true,
		used: 125,
		timestamp: 200,
		percent: 12.5,
		prompt: 'initial',
	});
	expect(JSON.stringify(info)).not.toContain('private');
});

test('a trace survives expired history without fabricated capacity or prompts', () => {
	const { log, read } = fixture();
	expect(read('missing')).toBeUndefined();
	log.record(saved, 0, {
		type: 'request',
		...request,
		context_window: undefined,
	});
	const info = read(saved.session_id);
	expect(info).toMatchObject({
		used: 350,
		model: 'model-a',
		timestamp: 110,
	});
	expect(info?.window).toBeUndefined();
	expect(info?.percent).toBeUndefined();
	expect(info?.prompt).toBeUndefined();
});

test('an ID alone cannot open saved prompts outside log retention', () => {
	const { history, read } = fixture();
	history.save('/current', 'expired', [
		{ role: 'user', text: 'private' },
	]);
	expect(read('expired')).toBeUndefined();
});

test('a resumed session ignores a rewound request in its retained log', () => {
	const { log, read } = fixture();
	const where = { workspace: '/current', session_id: 'current' };
	log.record(where, 0, { type: 'request', ...request });
	log.record(where, 1, {
		type: 'request',
		...request,
		input_tokens: 400,
		ended_at: 200,
	});
	log.record_outcome(where, 1, {
		type: 'revert',
		kind: 'rewind',
		files: false,
		reverted: 0,
		stale: 0,
		failed: 0,
	});
	expect(read()).toMatchObject({ used: 350, timestamp: 110 });
});

test('a redaction error never falls back to raw text', () => {
	const { log, read } = fixture();
	log.redact = () => {
		throw new Error(secret);
	};

	expect(read()).toBeUndefined();
});
