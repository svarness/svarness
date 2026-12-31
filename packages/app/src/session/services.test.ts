import {
	Conversation,
	display_reply,
	thinking_block,
	view_marker,
	type ConversationOptions,
} from '@svarness/core';
import { memory_writer } from '@svarness/core/testing';
import type {
	ChatMessage,
	ChatModel,
	ReplyInput,
	WidgetSource,
} from '@svarness/domain';
import { context_meter } from '@svarness/domain';
import { temp_folder } from '@svarness/domain/testing';
import type { CodemodeEnvironment } from '@svarness/local';
import { notice_text } from '@svarness/presentation';
import {
	observe_model,
	open_settings,
	storage_dir,
	type SavedModel,
} from '@svarness/store';
import { request_event } from '@svarness/store/testing';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { choose_model } from '../models/choices.ts';
import { log_redactor } from '../observe.ts';
import { capture_reload, reopen_session } from '../reload.ts';
import { Settings } from '../settings/settings.svelte.ts';
import { test_stores } from '../test/stores.ts';
import { usage_notice } from '../usage-text.ts';
import { bind_session_services } from './services.svelte.ts';

function session_file() {
	const dir = temp_folder('svarness-session-');

	return join(dir, 'state.sqlite');
}

let codemode_environment:
	| (() => CodemodeEnvironment | undefined)
	| undefined;

const tools = {
	async list_files() {
		throw Error('Unexpected list');
	},
	async read() {
		throw Error('Unexpected paged read');
	},
	async read_image() {
		return undefined;
	},
	async read_text() {
		return 'file text';
	},
	async codemode() {
		return 'local result';
	},
	bind_codemode_environment(
		resolve: () => CodemodeEnvironment | undefined,
	) {
		codemode_environment = resolve;
	},
};

function launch(database: string, model: ChatModel) {
	const session = recording_session({ model }, database);

	return {
		...session,
		shutdown() {
			session.close();
			session.dbs.close();
		},
	};
}

function launch_models(file: string) {
	const requests: SavedModel[] = [];

	const model: ChatModel = {
		async reply({ on_event }) {
			requests.push(session.session_model.value);
			on_event({ type: 'text', delta: 'answer' });
		},
	};

	const session = launch(file, model);

	return { ...session, requests };
}

test('restarting restores each session’s next request, not the most recently saved default', async () => {
	const file = session_file();
	const first = launch_models(file);
	const other = launch_models(file);
	const a = first.services.current_session();
	const b = other.services.current_session();
	const a_model = { provider: 'first', model: 'a', thinking: 'low' };

	const b_model = {
		provider: 'second',
		model: 'b',
		thinking: 'high',
	};

	choose_model(first.settings, 'first/a');
	first.settings.set('thinking', 'low');
	choose_model(other.settings, 'second/b');
	other.settings.set('thinking', 'high');
	other.session_model.save_default();
	await first.chat.send('still A');
	expect(first.requests).toEqual([a_model]);
	other.services.new_session();
	expect(other.session_model.value).toEqual(b_model);
	first.shutdown();
	other.shutdown();

	const reopened = launch_models(file);
	reopened.services.resume_session(a);
	await reopened.chat.send('resumed A');
	reopened.services.branch_session(0);
	expect(reopened.session_model.value).toEqual(a_model);
	reopened.services.resume_session(b);
	await reopened.chat.send('resumed B');
	reopened.services.new_session();
	await reopened.chat.send('new default');
	expect(reopened.requests).toEqual([a_model, b_model, b_model]);
});

test('only completed turns can be found and resumed on a fresh launch', async () => {
	const file = session_file();
	const gate = Promise.withResolvers<void>();

	const first = launch(file, {
		async reply({ on_event }) {
			on_event({ type: 'text', delta: 'partial' });
			await gate.promise;
			on_event({ type: 'text', delta: ' answer' });
		},
	});

	const turn = first.chat.send('hello');
	expect(first.services.list_sessions()).toEqual([]);
	gate.resolve();
	await turn;
	const [{ id }] = first.services.list_sessions();
	first.shutdown();

	let seen: readonly ChatMessage[] = [];

	const { chat, services, history } = launch(file, {
		async reply({ messages, on_event }) {
			seen = messages;
			on_event({ type: 'text', delta: 'second answer' });
		},
	});

	expect(chat.messages).toEqual([]);
	expect(services.list_sessions('partial').map((s) => s.id)).toEqual([
		id,
	]);
	expect(services.list_sessions('notfound')).toEqual([]);
	services.resume_session(id);
	expect(chat.messages.at(-1)?.text).toBe('partial answer');
	expect(seen).toEqual([]);
	await chat.send('follow-up');
	expect(seen.map((message) => message.text)).toEqual([
		'hello',
		'partial answer',
		'follow-up',
	]);
	expect(history.load('/project', id)).toHaveLength(4);
	services.new_session();
	expect(chat.messages).toEqual([]);
	expect(services.list_sessions()).toHaveLength(1);
	expect(history.list('/other')).toEqual([]);
});

test('a fresh launch restores the request and replays completed rounds once', async () => {
	const database = session_file();

	const breakdown = { used: 364_774, estimated: 360_000, parts: [] };

	const request = {
		type: 'request' as const,
		started_at: 1,
		ended_at: 2,
		input_tokens: 1284,
		output_tokens: 162,
		cache_read_tokens: 363_490,
		cache_write_tokens: 0,
		cost_usd: 0,
		context_window: 872_000,
	};

	const round = [
		{
			role: 'assistant',
			content: [
				{ type: 'text', text: 'Checking.' },
				{
					type: 'toolCall',
					id: 'a',
					name: 'read',
					arguments: { path: 'a.ts' },
				},
			],
		},
		{
			role: 'toolResult',
			toolCallId: 'a',
			toolName: 'read',
			content: [{ type: 'text', text: 'private result' }],
		},
	];

	const first = launch(database, {
		breakdown: () => breakdown,
		async reply({ on_event, on_round }) {
			on_event({ type: 'text', delta: view_marker(0) + 'Checking.' });
			on_event({ type: 'read', path: 'a.ts', failed: false });
			on_round!(round);
			on_event({ type: 'text', delta: '\n\nDone.' });
			on_event(request);
		},
	});

	await first.chat.send('inspect');
	first.chat.messages[1].views = [
		{ name: 'example', template: 'test', data: null },
	];
	const id = first.services.current_session();
	const display = display_reply(first.chat.messages[1]);
	first.shutdown();

	const sent: (readonly ChatMessage[])[] = [];

	const { chat, services, history } = launch(database, {
		async reply({ messages, on_event }) {
			sent.push(messages);
			on_event({ ...request, input_tokens: 10_000, ended_at: 3 });
		},
	});

	services.resume_session(id);
	expect(display_reply(chat.messages[1])).toBe(display);
	expect(services.list_sessions('private result')).toEqual([]);
	expect(context_meter(chat.messages)).toMatchObject({
		used: 364_774,
		window: 872_000,
		percent: 42,
	});
	expect(services.context_breakdown?.()).toEqual(breakdown);
	expect(services.usage('session').totals.requests).toBe(1);
	expect(sent).toEqual([]);
	await chat.send('follow-up');
	expect(sent[0][1]).toMatchObject({
		role: 'assistant',
		text: 'Done.',
		tool_context: { messages: round },
	});
	expect(sent[0][1].text).not.toContain('Checking.');
	const app = { database, conversation: chat, services };
	const resume = capture_reload(app);
	services.new_session();
	expect(services.context_breakdown?.()).toBeUndefined();
	expect(context_meter(chat.messages)).toBeUndefined();
	expect(reopen_session(resume, history, app)).toBe(true);
	expect(display_reply(chat.messages[1])).toBe(display);
	expect(chat.messages[1].reads?.[0].path).toBe('a.ts');
	expect(context_meter(chat.messages)?.used).toBe(373_490);
	expect(services.usage('session').totals.requests).toBe(2);
	await chat.send('after reload');
	expect(sent[1][1]).toEqual(sent[0][1]);
});

test('save and resume keep provider bytes, not secrets in summaries or lookalike tool fields', async () => {
	const cipher = 'gAAAA-sk-abcdefghijklmnopqrstuvwxyz==';
	const secret = 'private-service-value';

	const replay = {
		kind: 'response',
		encrypted: cipher,
		item: {
			type: 'reasoning',
			summary: [{ type: 'summary_text', text: secret }],
		},
	};

	let sent: readonly ChatMessage[] = [];

	const { chat, services, saved } = recording_session({
		redact: log_redactor(undefined, undefined, () => [secret]),
		model: {
			async reply({ messages, on_round, on_event }) {
				sent = messages;
				on_event({ type: 'thinking', delta: secret });
				on_event({ type: 'text', delta: 'Checking.' });
				on_event({ type: 'thinking', delta: 'Next.' });
				on_round!([
					{
						role: 'assistant',
						api: 'openai-codex-responses',
						content: [
							{
								type: 'thinking',
								thinking: secret,
								replay,
							},
							{
								type: 'thinking',
								thinking: 'Next.',
								replay: { ...replay, encrypted: secret },
							},
							{
								type: 'toolCall',
								id: 'a',
								name: 'lookup',
								arguments: {
									replay: { encrypted: cipher },
									signature: secret,
								},
							},
						],
					},
					{
						role: 'toolResult',
						toolCallId: 'a',
						toolName: 'lookup',
						content: [{ type: 'text', text: secret }],
					},
				]);
				on_event({ type: 'text', delta: 'Done.' });
			},
		},
	});

	const id = services.current_session();
	await chat.send('inspect');
	services.flush_session!();
	const disk = JSON.stringify(saved());
	expect(disk).not.toContain(secret);
	expect(disk.split(cipher)).toHaveLength(2);
	expect(thinking_block(chat.messages[1], 0)?.text).toBe(secret);
	services.new_session();
	services.resume_session(id);
	expect(thinking_block(chat.messages[1], 0)?.text).toBe(
		'[REDACTED:Known Secret]',
	);
	expect(thinking_block(chat.messages[1], 1)?.text).toBe('Next.');
	await chat.send('continue');
	expect(sent[1].tool_context?.messages[0]).toMatchObject({
		content: [
			{
				replay: {
					kind: 'response',
					encrypted: cipher,
					item: { summary: [{ text: '[REDACTED:Known Secret]' }] },
				},
			},
			{ type: 'thinking', thinking: 'Next.' },
			{ type: 'toolCall', id: 'a' },
		],
	});
});

test('resume skips damaged encrypted reasoning but keeps the surrounding round', () => {
	const { chat, history, services } = recording_session({
		model: { async reply() {} },
	});

	const replay = {
		kind: 'response',
		item: { type: 'reasoning' },
		encrypted: 'intact',
	};

	const intact = { type: 'thinking', thinking: 'Second.', replay };

	const call = {
		type: 'toolCall',
		id: 'a',
		name: 'read',
		arguments: { path: 'a.ts' },
	};

	const first = { type: 'thinking', thinking: 'First.' };

	const damaged = {
		...first,
		replay: {
			...replay,
			encrypted: 'gAAAA-[REDACTED:OpenAI/Anthropic API Key]==',
		},
	};

	const round = {
		role: 'assistant',
		api: 'openai-codex-responses',
		content: [damaged, intact, call],
	};

	history.save('/project', 'saved', [
		{
			role: 'assistant',
			text: 'Done.',
			tool_context: { messages: [round], text_end: 0 },
		},
	]);
	services.resume_session('saved');
	expect(chat.messages[0].tool_context?.messages).toEqual([
		{ ...round, content: [first, intact, call] },
	]);
});

test('resume keeps only uncompacted rounds, with secrets masked on disk', async () => {
	let sent: readonly ChatMessage[] = [];

	const { chat, services, saved } = recording_session({
		model: {
			async reply({ messages, on_round, on_event }) {
				sent = messages;
				const id = messages.at(-1)!.text;
				on_round!([
					{
						role: 'assistant',
						content: [
							{
								type: 'toolCall',
								id,
								name: 'inspect',
								arguments: { api_key: 'argument-credential' },
							},
						],
					},
					{
						role: 'toolResult',
						toolCallId: id,
						toolName: 'inspect',
						content: [
							{
								type: 'text',
								text: `${id} evidence\npassword=result-credential`,
							},
						],
					},
				]);
				on_event({ type: 'text', delta: 'Findings.\n\nDone.' });
				on_event({
					type: 'request',
					started_at: 10,
					ended_at: 11,
					input_tokens: 800,
					cache_read_tokens: 0,
					cache_write_tokens: 0,
					output_tokens: 1,
					context_window: 1000,
					cost_usd: 0,
				});
			},
			plan_compaction: () => ({
				from: 0,
				at: 2,
				tokens_before: 800,
				tokens_removed: 600,
			}),
			async summarize() {
				return { summary: 'Earlier findings', tokens: 10 };
			},
		},
	});

	const id = services.current_session();
	await chat.send('old');
	await chat.send('recent');
	services.flush_session!();
	expect(JSON.stringify(saved())).toContain('old evidence');
	expect(JSON.stringify(saved())).not.toContain('-credential');
	expect(JSON.stringify(chat.messages[1].tool_context)).toContain(
		'result-credential',
	);
	await chat.compact();
	services.new_session();
	expect(JSON.stringify(saved())).not.toContain('old evidence');
	services.resume_session(id);
	expect(context_meter(chat.messages)?.used).toBe(210);
	await chat.send('continue');
	expect(sent[0].text).toContain('Earlier findings');
	expect(sent.find((m) => m.role === 'assistant')?.text).toBe(
		'Findings.\n\nDone.',
	);
	expect(JSON.stringify(sent)).toContain('recent evidence');
	expect(JSON.stringify(sent)).not.toMatch(
		/old evidence|-credential/,
	);
});

function tracked_session() {
	const { files, writer } = memory_writer();

	const session = recording_session({
		writer,
		sources: [note],
		model: {
			async reply({ messages, on_change, on_event }) {
				await on_change!({
					path: 'a.ts',
					contents: messages.at(-1)!.text,
				});
				on_event({ type: 'text', delta: 'answer' });
				on_event({
					type: 'request',
					started_at: 1,
					ended_at: 2,
					input_tokens: 10,
					output_tokens: 5,
					cache_read_tokens: 0,
					cache_write_tokens: 0,
					cost_usd: 0.5,
				});
				on_event({
					type: 'tool_end',
					call_id: 'c',
					name: 'read',
					started_at: 1,
					ended_at: 2,
					is_error: false,
					result_bytes: 3,
				});
			},
		},
	});

	return { ...session, files };
}

test('saves telemetry with the turn and usage() reads it back for the session and workspace', async () => {
	const { chat, services } = tracked_session();
	await chat.send('hello');

	for (const scope of ['session', 'workspace'] as const) {
		const { totals, tools: top } = services.usage(scope);
		expect(totals).toMatchObject({
			turns: 1,
			requests: 1,
			tools: 1,
			input_tokens: 10,
			cost_usd: 0.5,
		});
		expect(top).toEqual([
			{ name: 'read', calls: 1, errors: 0, avg_ms: 1 },
		]);
	}
});

test('resumed usage counts every saved descendant once and lists each agent’s own work', () => {
	const { history, observability, services } = recording_session({
		model: answered,
	});

	const w = '/project';
	const messages = [{ role: 'user', text: 'review' }] as const;

	const agents = [
		['root', 'api', 'API', 200],
		['root', 'web', 'Web', 300],
		['api', 'a', 'Reviewer', 400],
		['web', 'b', 'Reviewer', 500],
	] as const;

	function record(id: string, input_tokens: number, model = 'lead') {
		const where = { workspace: w, session_id: id };
		observability.record(
			where,
			0,
			request_event(1, 2, {
				model,
				input_tokens,
				cost_usd: input_tokens / 10_000,
				...(id === 'b' && { error: 'Request failed.' }),
			}),
		);
		observability.end_turn(where);
	}

	history.save(w, 'root', messages);
	record('root', 100);
	history.save(w, 'unrelated', messages);
	record('unrelated', 600);

	for (const [parent, id, name, input] of agents) {
		history.save_agent(w, parent, id, name, messages, `spawn-${id}`);
		record(id, input, parent === 'root' ? 'lead' : 'worker');
	}

	services.resume_session('root');
	const report = services.usage('session', 'by_model');
	expect(report.totals).toMatchObject({
		requests: 5,
		input_tokens: 1500,
		cost_usd: 0.15,
	});
	expect(report.models).toContainEqual(
		expect.objectContaining({ model: 'worker', cost_usd: 0.09 }),
	);
	const notice = notice_text(usage_notice(services));
	expect(notice).toContain('Agent API › Reviewer:');
	expect(notice).toContain('Agent Web › Reviewer:');
	expect(report.agents).toHaveLength(4);

	for (const [, id, name, input_tokens] of agents)
		expect(report.agents).toContainEqual(
			expect.objectContaining({
				id,
				name,
				requests: 1,
				input_tokens,
			}),
		);
	expect(services.usage('workspace').totals.requests).toBe(6);

	observability.record_side(
		w,
		'a',
		'compaction',
		request_event(3, 4, { input_tokens: 10, cost_usd: 0.01 }),
	);
	expect(services.usage('session')).toMatchObject({
		totals: { requests: 5, input_tokens: 1510, cost_usd: 0.16 },
		side: [{ kind: 'compaction', requests: 1 }],
	});
});

test('resumed usage shows completed requests during a reply, then counts them once when saved', async () => {
	const file = session_file();

	const usage = {
		input_tokens: 10,
		output_tokens: 5,
		cost_usd: 0.25,
	};

	const first = launch(file, {
		async reply({ on_event }) {
			on_event({ type: 'text', delta: 'first answer' });
			on_event(request_event(1, 2, usage));
		},
	});

	await first.chat.send('hello');
	const id = first.services.current_session();
	first.shutdown();

	const streaming = Promise.withResolvers<ReplyInput['on_event']>();
	const finish = Promise.withResolvers<void>();

	const resumed = launch(file, {
		async reply({ on_event }) {
			streaming.resolve(on_event);
			await finish.promise;
		},
	});

	const { chat, services } = resumed;
	services.resume_session(id);

	const notice = () =>
		notice_text(usage_notice(services, chat.messages));

	const turn = chat.send('follow-up');
	const emit = await streaming.promise;
	emit(request_event(3, 4, usage));
	emit({ type: 'text', delta: 'still streaming' });
	expect(notice()).toMatch(
		/^This session: 2 requests total.*1 this turn/,
	);
	emit(request_event(5, 6, usage));
	const active = notice();
	expect(active).toMatch(
		/^This session: 3 requests total.*2 this turn.*↑20.*↓10.*\$0\.50/,
	);
	expect(active).toMatch(/\nSaved: 1 turn\s+1 request\b.*\$0\.25/);
	expect(services.usage('session').totals).toMatchObject({
		requests: 1,
		cost_usd: 0.25,
	});

	finish.resolve();
	await turn;
	expect(services.usage('session').totals).toMatchObject({
		requests: 3,
		input_tokens: 30,
		output_tokens: 15,
		cost_usd: 0.75,
	});
	const settled = notice();
	expect(settled).toMatch(/^This session: .*3 requests\b/);
	expect(settled).not.toContain('requests total');
	resumed.shutdown();
});

test('rewriting earlier messages drops the telemetry of the discarded turns', async () => {
	const { chat, services } = tracked_session();
	await chat.send('one');
	await chat.send('two');
	expect(services.usage('session').totals.turns).toBe(2);
	chat.messages.splice(
		2,
		2,
		{ role: 'user', text: 'changed' },
		{ role: 'assistant', text: 'no telemetry' },
	);
	expect(services.usage('session').totals).toMatchObject({
		turns: 1,
		requests: 1,
		tools: 1,
	});
});

function recording_session(
	options: ConversationOptions,
	database?: string,
) {
	const stores = test_stores({ database });
	let current: (() => string) | undefined;

	const chat: Conversation = new Conversation({
		...options,
		model: observe_model(options.model, stores, {
			workspace: '/project',
			session: () => current?.(),
			messages: () => chat.messages,
		}),
	});

	const settings_path =
		database && database !== ':memory:'
			? join(storage_dir(database), 'settings.json')
			: ':memory:';

	const settings = new Settings(open_settings(settings_path));
	const { session_model } = settings;

	const session = bind_session_services(
		chat,
		{ ...stores, session_model },
		'/project',
		tools,
	);

	current = () => session.services.current_session();
	const id = session.services.current_session();
	const saved = () => stores.history.load('/project', id);
	let closed = false;

	function close() {
		if (closed) return;
		closed = true;

		try {
			session.dispose();
		} finally {
			chat.dispose();
		}
	}

	onTestFinished(close);

	return {
		chat,
		close,
		saved,
		settings,
		session_model,
		on_saved: session.on_saved,
		observability: stores.observability,
		history: stores.history,
		dbs: stores.dbs,
		db: stores.db,
		services: session.services,
	};
}

test('a reply and its steered edit are saved while the extension report is still pending', async () => {
	const started = Promise.withResolvers<void>();
	const report = Promise.withResolvers<string>();

	const { chat, saved } = recording_session({
		writer: memory_writer().writer,
		model: {
			async reply({ on_change, on_event, steer }) {
				await on_change!({ path: 'a.ts', contents: 'new' });
				steer!();
				on_event({ type: 'text', delta: 'Finished.' });
			},
		},
		report() {
			started.resolve();

			return report.promise;
		},
	});

	const turn = chat.send('edit');
	chat.enqueue('also this', undefined, 'steer');
	await started.promise;
	expect(saved()?.map((m) => m.text)).toEqual([
		'edit',
		'_Created `a.ts`._',
		'also this',
		'Finished.',
	]);
	report.resolve('No diagnostics.');
	await turn;
	expect(saved()?.at(-1)?.text).toContain('No diagnostics.');
});

test('quitting mid-reply saves the reply and shared command as stopped, never the local command', async () => {
	const gate = Promise.withResolvers<void>();

	const { chat, close, saved } = recording_session({
		shell: {
			cwd: '/project',
			run: (_, { signal }) =>
				new Promise((_, reject) => {
					signal.addEventListener('abort', () =>
						reject(signal.reason),
					);
				}),
		},
		model: {
			async reply({ on_event }) {
				on_event({ type: 'text', delta: 'Partial' });
				await gate.promise;
				on_event({ type: 'text', delta: 'late' });
			},
		},
	});

	const turn = chat.send('hello');
	const shared = chat.run_bang('! shared');
	const local = chat.run_bang('!! local');
	close();
	const stopped = saved();
	expect(stopped?.map((m) => m.text)).toEqual([
		'hello',
		'Partial\n\n_Stopped._',
		'! shared',
	]);
	expect(stopped?.[2].commands?.[0].status).toBe('stopped');
	gate.resolve();
	await Promise.all([turn, shared, local]);
	expect(saved()).toEqual(stopped);
});

const answered: ChatModel = {
	async reply({ on_event }) {
		on_event({ type: 'text', delta: 'answer' });
	},
};

test('another session cannot write between the title read and the session save', () => {
	const file = session_file();
	const first = launch(file, answered);
	const other = launch(file, answered);
	other.db.exec('PRAGMA busy_timeout = 0');
	first.chat.restore([{ role: 'user', text: 'first' }]);
	other.chat.restore([{ role: 'user', text: 'other' }]);
	const { save } = first.history;
	let conflict: unknown;

	first.history.save = (workspace, id, messages) => {
		first.history.save = save;
		first.history.title(workspace, id);

		try {
			other.services.flush_session!();
		} catch (error) {
			conflict = error;
		}

		save(workspace, id, messages);
	};

	first.services.flush_session!();
	expect(conflict).toMatchObject({
		message: expect.stringContaining('database is locked'),
	});
	other.services.flush_session!();
	expect(first.saved()?.[0].text).toBe('first');
	expect(other.saved()?.[0].text).toBe('other');
});

async function failed_autosave() {
	const session = recording_session({ model: answered });
	session.db.exec('PRAGMA query_only = ON');
	await session.chat.send('hello');
	expect(session.services.save_error?.()).toContain(
		'Session save failed',
	);

	return session;
}

test('a failed autosave is visible, prevents switching and is retried without losing the turn', async () => {
	const { chat, db, saved, services } = await failed_autosave();
	expect(() => services.new_session()).toThrow('Session save failed');
	expect(chat.messages).toHaveLength(2);
	db.exec('PRAGMA query_only = OFF');
	services.list_sessions();
	expect(services.save_error?.()).toBeUndefined();
	expect(saved()?.at(-1)?.text).toBe('answer');
});

test('a failed final save reaches the caller even after a failed autosave', async () => {
	const { close } = await failed_autosave();
	expect(() => close()).toThrow('Session save failed');
});

test('old tool context restores exact activity positions without overriding the stored message', () => {
	const { db, chat, history, services } = recording_session({
		model: answered,
	});

	const marker = view_marker(0);
	history.save('/project', 'old', [
		{ role: 'assistant', text: 'Saved note.' },
	]);
	db.prepare('UPDATE messages SET parts_json = ?').run(
		JSON.stringify({
			role: 'user',
			text: 'Outdated note.',
			tool_context: {
				marker_text: marker + 'Done.',
				messages: [],
				text_end: marker.length,
			},
		}),
	);
	expect(history.load('/project', 'old')?.[0]).toMatchObject({
		role: 'assistant',
		text: 'Saved note.',
	});
	services.resume_session('old');
	expect(chat.messages[0].text).toBe(marker + 'Done.');
	expect(chat.messages[0].tool_context).toEqual({
		messages: [],
		text_end: marker.length,
	});
});

test('resume preserves thinking and reads around edits and checks without replaying them as text', async () => {
	const { chat, services, saved } = recording_session({
		writer: memory_writer({ 'a.ts': 'one' }).writer,
		model: {
			async reply({ on_event, on_change }) {
				on_event({ type: 'text', delta: 'Before.' });
				on_event({ type: 'thinking', delta: 'Inspect.' });
				on_event({ type: 'read', path: 'a.ts', failed: false });
				await on_change!({ path: 'a.ts', contents: 'two' });
				on_event({ type: 'read', path: 'missing.ts', failed: true });
				on_event({ type: 'thinking', delta: '\n\n' });
				on_event({ type: 'thinking', delta: 'Try b.' });
				on_event({ type: 'read', path: 'b.ts', failed: false });
				on_event({ type: 'text', delta: 'After.' });
			},
		},
	});

	await chat.send('go');
	const legacy = chat.messages.at(-1)!;
	legacy.check = { command: 'pnpm test', exitCode: 0, output: '' };
	legacy.text += '\n\n::check\n\n';
	const original = legacy.text;
	const display = display_reply(legacy);
	const [{ id }] = services.list_sessions();
	expect(saved()?.[1].text).toBe(
		'Before.\n\n_Edited `a.ts`._\n\nAfter.\n\n_Check `pnpm test`: exit code 0._',
	);
	services.new_session();
	expect(chat.messages).toEqual([]);
	services.resume_session(id);
	const reply = chat.messages.at(-1)!;
	expect(reply.changes).toEqual([
		{
			path: 'a.ts',
			before: 'one',
			after: 'two',
			status: 'applied',
		},
	]);
	expect(reply.check?.exitCode).toBe(0);
	expect(reply.text).toBe(original);
	expect(reply.reads).toEqual(legacy.reads);
	expect(reply.thinking).toEqual(legacy.thinking);
	expect(thinking_block(reply, 0)?.text).toBe('Inspect.');
	expect(thinking_block(reply, 1)?.text.trim()).toBe('Try b.');
	expect(display_reply(reply)).toBe(display);
	expect(display.split(/\n+/)).toEqual([
		'Before.',
		'::thinking(index=0)',
		'::read(index=0)',
		'::change(index=0)',
		'::read(index=1)',
		'::thinking(index=1)',
		'::read(index=2)',
		'After.',
		'::check',
		'',
	]);
});

test('rewinding the first turn reopens with no messages or turn usage and keeps session metadata', async () => {
	const { chat, services } = tracked_session();
	const id = services.current_session();
	chat.watch('note', { text: 'keep' });
	await chat.send('original');
	expect(services.usage('session').totals.requests).toBe(1);
	const title = services.session_title();

	await chat.rewind(0, { files: false });
	services.new_session();
	services.resume_session(id);
	expect(chat.messages).toEqual([]);
	expect(services.usage('session').totals).toMatchObject({
		turns: 0,
		requests: 0,
		tools: 0,
		cost_usd: 0,
	});
	expect(services.session_title()).toEqual(title);
	expect(chat.pinned.map((w) => w.args.text)).toEqual(['keep']);
});

test('rewinding forgets the telemetry of the dropped turns; a branch starts clean and leaves its parent alone', async () => {
	const { chat, files, services, history } = tracked_session();

	for (const text of ['one', 'two', 'three']) await chat.send(text);
	const parent = services.current_session();
	expect(services.usage('session').totals.turns).toBe(3);
	expect(services.branch_session(1)).toEqual({
		draft: 'two',
		images: [],
	});
	const branch = services.current_session();
	expect(branch).not.toBe(parent);
	expect(chat.messages.map((m) => m.role)).toEqual([
		'user',
		'assistant',
	]);
	expect(chat.messages[1].changes?.[0].status).toBe('applied');
	expect(services.usage('session').totals.turns).toBe(0);
	expect(history.load('/project', parent)).toHaveLength(6);
	expect(
		services.list_sessions().find((s) => s.id === branch),
	).toMatchObject({ parent_id: parent, parent_turn: 1 });
	expect(files['a.ts']).toBe('three');

	services.resume_session(parent);
	expect(services.usage('session').totals.turns).toBe(3);
	const { draft } = await chat.rewind(1, { files: true });
	expect(draft).toBe('two');
	expect(files['a.ts']).toBe('one');
	expect(chat.messages).toHaveLength(2);
	expect(services.usage('session').totals).toMatchObject({
		turns: 1,
		requests: 1,
		tools: 1,
	});
	expect(history.load('/project', parent)).toHaveLength(2);
	expect(() => services.branch_session(5)).toThrow('No turn');
});

test('an inline widget saves its last value on a session switch and resumes as ended', async () => {
	let emit!: (text: string) => void;

	const { chat, services } = recording_session({
		model: {
			async reply({ widgets, on_event }) {
				on_event({ type: 'text', delta: 'Pinned.' });
				await widgets!.watch('thing', {});
			},
		},
		sources: [
			{
				name: 'thing',
				description: 'A thing.',
				args: {},
				start(_args, send) {
					emit = (text) => send({ text, status: 'ok' });
					emit('one');
				},
			},
		],
	});

	await chat.send('watch');
	const id = services.current_session();
	emit('two');
	services.new_session();
	expect(chat.widgets).toEqual([]);
	services.resume_session(id);
	const widget = chat.messages[1].widgets![0];
	expect(widget).toMatchObject({
		source: 'thing',
		live: false,
		value: { text: 'two', status: 'ok' },
	});
	expect(chat.messages[1].text).toContain('::widget(id=1)');
	expect(chat.widgets).toEqual([]);
});

const note: WidgetSource = {
	name: 'note',
	description: 'A test source.',
	args: {
		text: {
			type: 'string',
			required: true,
			description: 'Text.',
		},
	},
	start(args, emit) {
		emit({ text: args.text, status: 'ok' });
	},
};

const reject_pins = `
	CREATE TEMP TRIGGER reject_pins AFTER UPDATE OF pins_json ON sessions
	BEGIN SELECT RAISE(ABORT, 'pin write failed'); END;
`;

test('a failed pin write rolls back the whole save and retry notifies hooks once after commit', async () => {
	const {
		chat,
		db,
		history,
		on_saved,
		saved,
		services,
		session_model,
		observability,
	} = tracked_session();

	const id = services.current_session();
	const selection = () => history.selection.load('/project', id);
	const usage = () => observability.usage('/project', id).totals;
	let saves = 0;

	on_saved(() => {
		saves++;
		db.exec('BEGIN; COMMIT');
	});

	db.exec(reject_pins);
	chat.watch('note', { text: 'keep' });
	await chat.send('hello');
	expect(services.save_error?.()).toContain('pin write failed');
	db.exec('DROP TRIGGER reject_pins');
	expect(saved()).toBeUndefined();
	expect(selection()).toBeUndefined();
	expect(history.load_pins('/project', id)).toEqual([]);
	expect(saves).toBe(0);

	services.flush_session!();
	expect(services.save_error?.()).toBeUndefined();
	expect(saved()?.at(-1)?.text).toContain('answer');
	expect(selection()).toEqual(session_model.value);
	expect(usage()).toMatchObject({ requests: 1, tools: 1 });
	expect(history.load_pins('/project', id)).toEqual(chat.pins());
	expect(saves).toBe(1);
	services.flush_session!();
	expect(saves).toBe(1);
});

test('retrying a failed rewrite drops usage relative to the last committed transcript', async () => {
	const { chat, db, history, saved, services, observability } =
		tracked_session();

	const id = services.current_session();
	const widget = chat.watch('note', { text: 'original' });
	await chat.send('hello');
	const original = saved();
	const pins = chat.pins();

	db.exec(reject_pins);
	chat.messages[1] = { role: 'assistant', text: 'replacement' };
	chat.unwatch(widget.id);
	expect(() => services.flush_session!()).toThrow('pin write failed');
	db.exec('DROP TRIGGER reject_pins');
	expect(saved()).toEqual(original);
	expect(history.load_pins('/project', id)).toEqual(pins);
	expect(observability.usage('/project', id).totals.requests).toBe(1);

	services.flush_session!();
	expect(saved()?.at(-1)?.text).toBe('replacement');
	expect(history.load_pins('/project', id)).toEqual([]);
	expect(observability.usage('/project', id).totals.requests).toBe(0);
});

test('pinned widgets are saved with the session and start again on resume', async () => {
	const { chat, services, history } = recording_session({
		model: answered,
		sources: [note],
	});

	chat.watch('note', { text: 'first' });
	chat.watch('note', { text: 'second' });
	await chat.send('hello');
	const id = services.current_session();
	expect(history.load_pins('/project', id)).toEqual([
		{ source: 'note', args: { text: 'first' } },
		{ source: 'note', args: { text: 'second' } },
	]);
	chat.unwatch(chat.pinned[0].id);
	services.list_sessions();
	expect(history.load_pins('/project', id)).toEqual([
		{ source: 'note', args: { text: 'second' } },
	]);
	services.new_session();
	expect(chat.pinned).toEqual([]);
	services.resume_session(id);
	expect(
		chat.pinned.map((w) => [w.args.text, w.live, w.value.text]),
	).toEqual([['second', true, 'second']]);
});

test('a name given to a session outlives the turn that follows it', async () => {
	const { chat, services } = recording_session({ model: answered });
	await chat.send('what should we build?');
	expect(services.list_sessions()[0].title).toBe(
		'what should we build?',
	);
	expect(services.rename_session('  PR   review ')).toBe('PR review');
	expect(services.session_title()).toEqual({
		title: 'PR review',
		source: 'manual',
	});

	await chat.send('and then?');
	expect(services.list_sessions()[0].title).toBe('PR review');
});

test('script data and measurements follow the session that ran the code', async () => {
	const { chat, services } = recording_session({ model: answered });

	const run = {
		queueMs: 1,
		startupMs: 2,
		elapsedMs: 10,
		toolMs: 3,
		calls: 2,
		failures: 1,
		inputBytes: 1200,
		outputBytes: 2048,
		reused: false,
	};

	expect(codemode_environment).toBeDefined();
	expect(services.codemode_measures?.()).toBeUndefined();

	const first = services.current_session();

	codemode_environment?.()?.commit?.({
		set: { count: 1 },
		delete: [],
	});
	codemode_environment?.()?.metrics?.(run);

	expect(services.codemode_measures?.()).toEqual({
		runs: 1,
		calls: 2,
		failures: 1,
		reused: 0,
		queueMs: 1,
		startupMs: 2,
		elapsedMs: 10,
		toolMs: 3,
		inputBytes: 1200,
		outputBytes: 2048,
	});
	expect(notice_text(usage_notice(services))).toContain(
		'Codemode: 1 run, 2 calls (1 failed), 10 ms, 1.2 kB in / 2.0 kB out',
	);
	expect(services.save_error?.()).toBeUndefined();
	expect(chat.messages).toEqual([]);

	services.new_session();
	expect(services.current_session()).not.toBe(first);
	expect(services.codemode_measures?.()).toBeUndefined();
	expect(codemode_environment?.()?.store).toEqual({});
});
