import type { ChatMessage, PinnedWidget } from '@svarness/domain';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
	expired_sessions,
	max_image_bytes,
	open_history,
	open_history_database,
	trim_undo_data,
} from './index.ts';

test('only displayed transcript fields survive reopening the database file', () => {
	const dir = mkdtempSync(join(tmpdir(), 'svarness-history-'));

	try {
		const file = join(dir, 'state.db');

		const user = {
			role: 'user',
			text: '  one\n two  ',
			raw: 'not part of transcript',
		} as const;

		const reply = {
			role: 'assistant',
			text: 'Answer\nwith lines',
		} as const;

		{
			using db = open_history_database(file);
			const history = open_history(db);
			history.save('workspace', 'first', [user]);
			history.save('workspace', 'first', [user, reply]);
		}

		expect(readFileSync(file).includes(user.raw)).toBe(false);
		using db = open_history_database(file);
		const history = open_history(db);
		expect(history.load('workspace', 'first')).toEqual([
			{ role: 'user', text: user.text },
			reply,
		]);
		expect(history.list('workspace')).toEqual([
			{
				id: 'first',
				title: 'one two',
				updated: expect.any(Number),
				parent_id: null,
				parent_turn: null,
			},
		]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('an in-memory history isolates workspaces, skips empty sessions and rejects partial snapshots', () => {
	using db = open_history_database(':memory:');
	const store = open_history(db);

	const id = "a'; DROP TABLE sessions; --",
		workspace = "a' OR '1' = '1";

	const first = { role: 'assistant', text: 'first' } as const;
	const other = { role: 'user', text: 'other' } as const;
	store.save(workspace, id, []);
	expect(store.list(workspace)).toEqual([]);
	expect(store.load(workspace, id)).toBeUndefined();
	store.save(workspace, id, [first]);
	expect(store.load('elsewhere', id)).toBeUndefined();
	store.save('elsewhere', id, [other]);
	expect(() =>
		store.save(workspace, id, [
			other,
			{ role: 'tool', text: 'raw' } as unknown as ChatMessage,
		]),
	).toThrow();
	expect(store.load(workspace, id)).toEqual([first]);
	expect(store.load('elsewhere', id)).toEqual([other]);
	expect(store.list(workspace).map((s) => s.title)).toEqual([
		'first',
	]);
	expect(store.list('elsewhere').map((s) => s.title)).toEqual([
		'other',
	]);
	using fresh = open_history_database(':memory:');
	expect(open_history(fresh).list('elsewhere')).toEqual([]);
});

test('list bounds recent summaries without truncating the restorable transcript', () => {
	using db = open_history_database(':memory:');
	const store = open_history(db);
	{
		const messages: ChatMessage[] = [
			{ role: 'user', text: '🐕'.repeat(81) },
		];

		for (let i = 0; i < 101; i++)
			store.save('w', String(i), messages);
		store.save('w', '0', messages);
		const recent = store.list('w');
		expect(recent).toHaveLength(100);
		expect(recent[0]).toEqual({
			id: '0',
			title: '🐕'.repeat(80),
			updated: expect.any(Number),
			parent_id: null,
			parent_turn: null,
		});
		expect(recent.some((s) => s.id === '1')).toBe(false);
		expect(store.load('w', '1')).toEqual(messages);
	}
});

test('large changes and the check result survive a reload', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);
	const big = 'é'.repeat(300_000);
	const check = { command: 'pnpm test', exitCode: 1, output: 'boom' };

	const changes = [
		{
			path: 'a.ts',
			before: 'one',
			after: 'two',
			status: 'applied' as const,
		},
		{
			path: 'new.ts',
			before: null,
			after: 'fresh',
			status: 'declined' as const,
			error: 'no',
		},
		{
			path: 'big.ts',
			before: big,
			after: big + 'y',
			status: 'applied' as const,
		},
	];

	const messages = [
		{ role: 'user' as const, text: 'go' },
		{ role: 'assistant' as const, text: 'Done.', changes, check },
	];

	history.save('w', 's', messages);
	history.save('w', 's', messages);
	const loaded = history.load('w', 's')!;
	expect(loaded[0]).toEqual({ role: 'user', text: 'go' });
	expect(loaded[1].check).toEqual(check);
	expect(loaded[1].changes).toEqual(changes);
	expect(
		db.prepare('SELECT count(*) AS n FROM messages').get(),
	).toEqual({ n: 2 });
	history.save('w', 's', [
		messages[0],
		{ ...messages[1], check: { ...check, exitCode: 0 } },
	]);
	expect(history.load('w', 's')![1].check?.exitCode).toBe(0);
});

test('a pinned widget keeps its last value across a reload, as ended', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);

	const widget = {
		id: 2,
		source: 'file',
		args: { path: 'greet.ts' },
		value: {
			text: 'Hello',
			data: { lines: 1 },
			status: 'ok' as const,
		},
		updated_at: 1234,
		live: true,
	};

	history.save('w', 's', [
		{ role: 'user', text: 'watch it' },
		{
			role: 'assistant',
			text: 'Ok.\n\n_Watching file path=greet.ts; current value: Hello_',
			widgets: [widget],
		},
	]);
	expect(history.load('w', 's')![1].widgets).toEqual([
		{ ...widget, live: false },
	]);
	history.save('w', 's', [
		{ role: 'user', text: 'watch it' },
		{
			role: 'assistant',
			text: 'Ok.\n\n_Watching file path=greet.ts; current value: Hi_',
			widgets: [{ ...widget, value: { text: 'Hi', status: 'ok' } }],
		},
	]);
	expect(history.load('w', 's')![1].widgets![0].value.text).toBe(
		'Hi',
	);
});

test('views keep their template and data, never a script, and oversized ones keep only the name', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);

	const view = {
		name: 'Lines',
		template: '<Text>{data.n}</Text>',
		data: { n: 3 },
		script: 'return {n: 3}',
	};

	history.save('w', 's', [
		{ role: 'user', text: 'view it' },
		{
			role: 'assistant',
			text: 'Ok.\n\n_View "Lines" (template + data recorded)_',
			views: [
				view,
				{ name: 'Big', template: '', data: 'x'.repeat(70_000) },
			],
		},
	]);

	const row = db
		.prepare<{ parts_json: string }, []>(
			"SELECT parts_json FROM messages WHERE role = 'assistant'",
		)
		.get()!;

	expect(row.parts_json).not.toContain('return');
	expect(history.load('w', 's')![1].views).toEqual([
		{
			name: 'Lines',
			template: '<Text>{data.n}</Text>',
			data: { n: 3 },
		},
		{
			name: 'Big',
			template: '',
			data: null,
			error: 'View too large to keep.',
		},
	]);
});

test('reopening a current database keeps sessions and the schema unchanged', () => {
	using db = open_history_database(':memory:');

	const fresh = () =>
		db
			.prepare('SELECT sql FROM sqlite_schema ORDER BY name')
			.values();

	const history = open_history(db);
	history.save('w', 's', [{ role: 'user', text: 'hello' }]);
	const before = fresh();
	const reopened = open_history(db);
	expect(fresh()).toEqual(before);
	expect(reopened.load('w', 's')).toEqual([
		{ role: 'user', text: 'hello' },
	]);
});

test('a user message keeps small images, and a large one keeps only its details', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);

	const small = {
		name: 'a.png',
		mime: 'image/png',
		data: 'AAAA',
		bytes: 3,
	};

	const large = {
		name: 'big.png',
		mime: 'image/png',
		data: 'B'.repeat(10),
		bytes: max_image_bytes + 1,
	};

	history.save('w', 's', [
		{
			role: 'user',
			text: '[Image #1] [Image #2]',
			images: [small, large],
		},
		{ role: 'assistant', text: 'ok' },
	]);
	const [user, reply] = history.load('w', 's')!;
	expect(user.images).toEqual([
		small,
		{ ...large, data: '', omitted: true },
	]);
	expect(reply.images).toBeUndefined();
	history.save('w', 's', [user, reply]);
	expect(history.load('w', 's')![0].images).toEqual(user.images);
});

test('a compaction stays on its user message, so a resume sends the same summary', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);

	const compaction = {
		summary: '## Goal\nFix the query.',
		turns: 1,
		tokens_before: 900,
		tokens_after: 120,
		created_at: 5,
		files: ['db.ts'],
		skills: ['sql'],
		widgets: ['#1 clock'],
	};

	const messages: ChatMessage[] = [
		{ role: 'user', text: 'one' },
		{ role: 'assistant', text: 'done' },
		{ role: 'user', text: 'two' },
		{ role: 'assistant', text: 'ok' },
	];

	history.save('w', 's', messages);
	history.save('w', 's', [
		...messages.slice(0, 2),
		{ ...messages[2], compaction },
		messages[3],
	]);

	const loaded = history.load('w', 's')!;

	expect(loaded).toHaveLength(4);
	expect(loaded[2].compaction).toEqual(compaction);
	expect(loaded[0].compaction).toBeUndefined();
});

test('an assistant message keeps its thinking text and time', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);

	const thinking = {
		text: 'Check the tests first.',
		started_at: 5,
		ms: 2300,
	};

	history.save('w', 's', [
		{ role: 'user', text: 'hi' },
		{ role: 'assistant', text: 'ok', thinking },
		{ role: 'user', text: 'again' },
		{
			role: 'assistant',
			text: 'sure',
			thinking: { text: '', started_at: 9, ms: 4000 },
		},
	]);
	const loaded = history.load('w', 's')!;
	expect(loaded[1].thinking).toEqual(thinking);
	expect(loaded[3].thinking).toEqual({
		text: '',
		started_at: 9,
		ms: 4000,
	});
	expect(loaded[0].thinking).toBeUndefined();
});

test('a branch is a new session that remembers its parent and turn, leaving the parent untouched', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);

	const changes = [
		{
			path: 'a.ts',
			before: 'one',
			after: 'two',
			status: 'reverted' as const,
		},
	];

	const original: ChatMessage[] = [
		{ role: 'user', text: 'first' },
		{ role: 'assistant', text: 'one', changes },
		{ role: 'user', text: 'second' },
		{ role: 'assistant', text: 'two' },
	];

	history.save('w', 'parent', original);
	history.branch('w', 'parent', 1, 'child', original.slice(0, 2));
	expect(history.load('w', 'child')).toEqual(original.slice(0, 2));
	expect(history.load('w', 'parent')).toEqual(original);
	const sessions = history.list('w');
	expect(sessions.find((s) => s.id === 'child')).toEqual({
		id: 'child',
		title: 'first',
		updated: expect.any(Number),
		parent_id: 'parent',
		parent_turn: 1,
	});
	expect(
		sessions.find((s) => s.id === 'parent')?.parent_id,
	).toBeNull();
	history.save('w', 'child', [
		...original.slice(0, 2),
		{ role: 'user', text: 'third' },
	]);
	expect(history.list('w', 'third')[0]).toMatchObject({
		id: 'child',
		parent_id: 'parent',
		parent_turn: 1,
	});
	history.branch('w', 'parent', 0, 'empty', []);
	expect(history.load('w', 'empty')).toEqual([]);
	expect(() => history.branch('w', 'missing', 0, 'x', [])).toThrow(
		'not found',
	);
	expect(() => history.branch('w', 'parent', 0, 'child', [])).toThrow(
		'already exists',
	);
	expect(() =>
		history.branch('elsewhere', 'parent', 0, 'y', []),
	).toThrow('not found');
	expect(history.load('w', 'x')).toBeUndefined();
});

test('prompts lists user messages from other sessions in the workspace, oldest first', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);

	const turn = (q: string): ChatMessage[] => [
		{ role: 'user', text: q },
		{ role: 'assistant', text: 'a' },
	];

	history.save('/w', 'old', [
		...turn('first'),
		{
			role: 'user',
			text: 'agent\n\nsecond\n\nroom',
			delivery: [
				{ team: true, length: 5, commands: 0 },
				{ team: false, length: 6, commands: 0 },
				{
					peer: { sender: 'member', body: 'post' },
					length: 4,
					commands: 0,
				},
			],
		},
		{ role: 'assistant', text: 'a' },
		{
			role: 'user',
			text: 'private',
			delivery: [{ peer: true, length: 7, commands: 0 }],
		},
	]);
	history.save('/w', 'current', turn('now'));
	history.save('/other', 'x', turn('elsewhere'));
	expect(history.prompts('/w', 'current')).toEqual([
		'first',
		'second',
	]);
	expect(history.prompts('/w', 'current', 1)).toEqual(['second']);
});

test('pinned widgets are saved with a session, cleared when none remain, and ignored when damaged', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);
	history.save('w', 's', [{ role: 'user', text: 'hi' }]);
	expect(history.load_pins('w', 's')).toEqual([]);

	const pins: PinnedWidget[] = [
		{ source: 'file', args: { path: 'a.ts' } },
		{ source: 'git_status', args: {}, reply_id: 2 },
	];

	history.save_pins('w', 's', pins);
	expect(history.load_pins('w', 's')).toEqual(pins);
	expect(history.load_pins('w', 'other')).toEqual([]);
	db.exec('UPDATE sessions SET pins_json = \'[1,{"source":3}]\'');
	expect(history.load_pins('w', 's')).toEqual([]);
	db.exec("UPDATE sessions SET pins_json = 'not json'");
	expect(history.load_pins('w', 's')).toEqual([]);
	history.save_pins('w', 's', []);
	expect(history.load_pins('w', 's')).toEqual([]);
});

test('a name is kept by later saves, while a derived title follows the transcript', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);

	history.save('w', 's', [{ role: 'user', text: 'first question' }]);
	expect(history.title('w', 's')).toEqual({
		title: 'first question',
		source: 'derived',
	});

	expect(history.set_title('w', 's', '  PR   review  ')).toBe(
		'PR review',
	);
	expect(history.title('w', 's')).toEqual({
		title: 'PR review',
		source: 'manual',
	});

	history.save('w', 's', [
		{ role: 'user', text: 'a different first question' },
		{ role: 'assistant', text: 'an answer' },
	]);
	expect(history.list('w')).toEqual([
		{
			id: 's',
			title: 'PR review',
			updated: expect.any(Number),
			parent_id: null,
			parent_turn: null,
		},
	]);
});

test('a name set before the first message is the one that turn is saved under', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);

	expect(history.title('w', 'planned')).toBeUndefined();
	history.set_title('w', 'planned', 'voice input');
	history.save('w', 'planned', [
		{ role: 'user', text: 'Let us add a talk plugin.' },
	]);

	expect(history.title('w', 'planned')).toEqual({
		title: 'voice input',
		source: 'manual',
	});
	expect(history.load('w', 'planned')).toEqual([
		{ role: 'user', text: 'Let us add a talk plugin.' },
	]);
});

test('a session name is one line, capped at 80 characters', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);

	expect(history.set_title('w', 's', `a\n${'🐕'.repeat(90)}`)).toBe(
		'a ' + '🐕'.repeat(78),
	);
});

test('a command keeps its status and the last 16 KB of output', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);

	const run = {
		command: 'pnpm test',
		cwd: '/work',
		status: 'done',
		exit_code: 1,
		output: 'x'.repeat(20_000) + 'END',
		started_at: 1,
		ended_at: 2,
	} as const;

	history.save('w', 's', [
		{ role: 'user', text: 'test' },
		{ role: 'assistant', text: 'ran', commands: [run] },
	]);

	const [kept] = history.load('w', 's')![1].commands!;

	expect(kept).toEqual({ ...run, output: run.output.slice(-16_384) });
	expect(kept.output.endsWith('END')).toBe(true);
});

test('search_messages finds excerpts with session, turn and role, in this workspace only, without the current session', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);

	history.save('/w', 'old', [
		{ role: 'user', text: 'first question' },
		{ role: 'assistant', text: 'ok' },
		{ role: 'user', text: 'why does the build fail on windows?' },
		{
			role: 'assistant',
			text: 'The windows build failed because the path separator was hard-coded; use join().',
		},
	]);

	history.save('/w', 'current', [
		{ role: 'user', text: 'windows build again' },
	]);
	history.save('/other', 'x', [
		{ role: 'user', text: 'windows build elsewhere' },
	]);

	const hits = history.search_messages(
		'/w',
		'current',
		'windows build',
		10,
	);

	expect(hits.map((h) => [h.session_id, h.turn, h.role])).toEqual(
		expect.arrayContaining([
			['old', 1, 'user'],
			['old', 1, 'assistant'],
		]),
	);
	expect(hits.every((h) => h.session_id === 'old')).toBe(true);
	expect(hits[0].title).toBe('first question');
	expect(hits.map((h) => h.excerpt).join(' ')).toContain('«windows»');
	expect(history.search_messages('/w', 'old', 'windows', 10)).toEqual(
		[expect.objectContaining({ session_id: 'current' })],
	);
});

test('search_messages caps hits per session and ignores queries without words', () => {
	using db = open_history_database(':memory:');
	const history = open_history(db);

	history.save(
		'/w',
		'long',
		Array.from({ length: 6 }, (_, i): ChatMessage => ({
			role: i % 2 ? 'assistant' : 'user',
			text: `cache note ${i}`,
		})),
	);

	history.save('/w', 'short', [{ role: 'user', text: 'cache' }]);

	const hits = history.search_messages('/w', 'none', 'cache', 10);

	expect(hits.filter((h) => h.session_id === 'long')).toHaveLength(2);
	expect(hits.some((h) => h.session_id === 'short')).toBe(true);
	expect(
		history.search_messages('/w', 'none', 'cache', 1),
	).toHaveLength(1);
	expect(history.search_messages('/w', 'none', '"*', 10)).toEqual([]);
});

function coordinator_with_agents() {
	const db = open_history_database(':memory:');
	const history = open_history(db);
	history.save('w', 'c', [
		{ role: 'user', text: 'plan the migration' },
		{ role: 'assistant', text: 'ok' },
	]);
	history.save_agent('w', 'c', 'a1', 'reviewer', [
		{ role: 'user', text: 'check the zebra module' },
		{ role: 'assistant', text: 'zebra looks fine' },
	]);
	history.save_agent('w', 'c', 'a2', 'tester', [
		{ role: 'user', text: 'run the tests' },
	]);

	return { db, history };
}

test('agents are listed under their coordinator, not in the recent sessions or title search', () => {
	const { db, history } = coordinator_with_agents();
	using _ = db;

	expect(history.list('w').map((s) => s.id)).toEqual(['c']);
	expect(history.list('w', 'zebra')).toEqual([]);
	expect(history.list('w', 'check the zebra')).toEqual([]);
	expect(history.agents('w', 'c')).toEqual([
		expect.objectContaining({
			id: 'a1',
			name: 'reviewer',
			title: 'check the zebra module',
		}),
		expect.objectContaining({ id: 'a2', name: 'tester' }),
	]);
	expect(history.agents('other', 'c')).toEqual([]);
	expect(history.saved_agent('w', 'a1')).toEqual({
		parent: 'c',
		name: 'reviewer',
	});
	expect(history.saved_agent('w', 'c')).toBeUndefined();
	expect(history.saved_agent('other', 'a1')).toBeUndefined();
	expect(history.load('w', 'a1')).toEqual([
		{ role: 'user', text: 'check the zebra module' },
		{ role: 'assistant', text: 'zebra looks fine' },
	]);
	expect(history.prompts('w', 'none')).toEqual([
		'plan the migration',
	]);
});

test('saving an agent again replaces its transcript and keeps its link', () => {
	const { db, history } = coordinator_with_agents();
	using _ = db;
	history.save_agent('w', 'c', 'a2', 'tester', [
		{ role: 'user', text: 'run the tests' },
		{ role: 'assistant', text: 'all pass' },
	]);
	expect(history.agents('w', 'c')).toHaveLength(2);
	expect(history.load('w', 'a2')).toHaveLength(2);
	history.save('w', 'a2', [
		{ role: 'user', text: 'run the tests' },
		{ role: 'assistant', text: 'all pass' },
		{ role: 'user', text: 'again' },
	]);
	expect(history.agents('w', 'c')).toHaveLength(2);
	expect(history.list('w').map((s) => s.id)).toEqual(['c']);
});

test('an agent needs a saved parent and cannot replace a session or change parents', () => {
	const { db, history } = coordinator_with_agents();
	using _ = db;
	const m = [{ role: 'user', text: 'x' }] as const;

	expect(() => history.save_agent('w', 'nope', 'b', 'n', m)).toThrow(
		'Coordinator session not found.',
	);
	expect(() => history.save_agent('other', 'c', 'b', 'n', m)).toThrow(
		'Coordinator session not found.',
	);
	history.save_agent('w', 'a1', 'b', 'n', m);
	expect(() => history.save_agent('w', 'b', 'a1', 'n', m)).toThrow(
		'not an agent of this session',
	);
	expect(() => history.save_agent('w', 'c', 'c', 'n', m)).toThrow(
		'its own coordinator',
	);
	expect(() => history.save_agent('w', 'c', 'b', ' ', m)).toThrow(
		'needs a name',
	);
	history.save('w', 'plain', [{ role: 'user', text: 'plain' }]);
	expect(() => history.save_agent('w', 'c', 'plain', 'n', m)).toThrow(
		'not an agent of this session',
	);
	history.save('w', 'c2', [{ role: 'user', text: 'second' }]);
	expect(() => history.save_agent('w', 'c2', 'a1', 'n', m)).toThrow(
		'not an agent of this session',
	);
	expect(history.agents('w', 'c')).toHaveLength(2);
});

test('retention keeps the entire tree of a recent, pinned or open worker', () => {
	const { db, history } = coordinator_with_agents();
	using _ = db;

	const edit: ChatMessage = {
		role: 'assistant',
		text: 'done',
		changes: [
			{ path: 'x', status: 'applied', before: 'a', after: 'b' },
		],
	};

	history.save('w', 'c', [edit]);
	history.save('w', 'a1', [edit]);
	history.save_agent('w', 'a1', 'worker', 'tester', [edit]);
	db.exec("UPDATE sessions SET updated = 1 WHERE id <> 'worker'");
	const now = Date.now();
	const worker = { workspace: 'w', id: 'worker' };
	expect(expired_sessions(db, 1, now)).toEqual([]);
	db.exec('UPDATE sessions SET updated = 1');
	expect(expired_sessions(db, 1, now, [worker])).toEqual([]);
	expect(trim_undo_data(db, 1, now, [worker])).toBe(0);
	history.save_pins('w', 'worker', [
		{ source: 'git_status', args: {} },
	]);
	expect(expired_sessions(db, 1, now)).toEqual([]);
	expect(trim_undo_data(db, 1, now)).toBe(0);
	history.save_pins('w', 'worker', []);
	const other = { workspace: 'other', id: 'worker' };
	expect(
		expired_sessions(db, 1, now, [other])
			.map((s) => s.id)
			.sort(),
	).toEqual(['a1', 'a2', 'c', 'worker']);
	expect(trim_undo_data(db, 1, now, [other])).toBe(3);
});

test('search_messages includes agent sessions and labels hits with the agent name', () => {
	const { db, history } = coordinator_with_agents();
	using _ = db;
	const hits = history.search_messages('w', 'current', 'zebra', 10);

	expect(hits.map((h) => [h.session_id, h.agent])).toEqual([
		['a1', 'reviewer'],
		['a1', 'reviewer'],
	]);
	expect(
		history.search_messages('w', 'current', 'plan', 10)[0],
	).not.toHaveProperty('agent');
});

test('deleting a coordinator deletes its agents, their messages and search entries', () => {
	const { db, history } = coordinator_with_agents();
	using _ = db;
	history.save('w', 'c2', [{ role: 'user', text: 'zebra other' }]);
	history.save_agent('w', 'c2', 'b1', 'reviewer', [
		{ role: 'user', text: 'zebra again' },
	]);

	let parent = 'a1';

	for (let i = 0; i < 12; i++) {
		const id = 'worker-' + i;
		history.save_agent('w', parent, id, 'reviewer', [
			{ role: 'user', text: 'zebra nested' },
		]);
		parent = id;
	}

	expect(history.remove('w', 'c')).toBe(true);
	expect(history.remove('w', 'c')).toBe(false);
	expect(history.load('w', 'c')).toBeUndefined();
	expect(history.load('w', 'a1')).toBeUndefined();
	expect(history.load('w', 'a2')).toBeUndefined();
	expect(history.agents('w', 'c')).toEqual([]);
	expect(history.agents('w', 'c2')).toHaveLength(1);
	expect(
		history
			.search_messages('w', 'none', 'zebra', 10)
			.map((h) => h.session_id)
			.sort(),
	).toEqual(['b1', 'c2']);
	expect(db.prepare('SELECT count(*) FROM turns').values()).toEqual([
		[2],
	]);
	expect(history.remove('w', 'b1')).toBe(true);
	expect(history.load('w', 'c2')).toHaveLength(1);
});
