import type { ChatMessage, Mail } from '@svarness/domain';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import type { Database } from '../db.ts';
import { open_history, open_history_database } from './index.ts';

const user = (text: string): ChatMessage => ({ role: 'user', text });

const answer = (text: string): ChatMessage => ({
	role: 'assistant',
	text,
});

function with_database(
	run: (store: ReturnType<typeof open_history>, db: Database) => void,
) {
	const dir = mkdtempSync(join(tmpdir(), 'svarness-relational-'));

	try {
		using db = open_history_database(join(dir, 'state.db'));
		run(open_history(db), db);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test('the saved mailbox follows its coordinator, not a workspace neighbour or a branch', () => {
	with_database((store, db) => {
		const mail: Mail = {
			id: 'm9',
			time: 1234,
			from: 'reviewer',
			to: 'coordinator',
			kind: 'result',
			text: 'first workspace',
			commands: [
				{
					command: 'check',
					status: 'done',
					cwd: 'work',
					output: 'private output',
				},
			],
			deliveries: [{ recipient: 'coordinator', outcome: 'queued' }],
		};

		store.save('w', 'c', [user('first')]);
		store.save('other', 'c', [user('second')]);
		store.mailbox.save('w', 'c', mail);
		store.mailbox.save('other', 'c', {
			...mail,
			text: 'second workspace',
		});
		mail.deliveries[0].outcome = 'inbox';
		store.mailbox.save('w', 'c', mail);
		store.branch('w', 'c', null, 'branch', [user('first')]);

		using other = open_history_database(db.filename);
		const { mailbox } = open_history(other);

		expect(mailbox.load('w', 'c')).toMatchObject([
			{
				id: mail.id,
				time: mail.time,
				text: mail.text,
				commands: [{ command: 'check', output: '' }],
				deliveries: mail.deliveries,
			},
		]);
		expect(mailbox.load('w', 'branch')).toEqual([]);
		store.remove('w', 'c');
		expect(mailbox.load('w', 'c')).toEqual([]);
		expect(mailbox.load('other', 'c')).toMatchObject([
			{
				text: 'second workspace',
				deliveries: [{ outcome: 'queued' }],
			},
		]);
	});
});

test('reopening keeps same-named workers and saved results under their immediate parent', () => {
	with_database((store, db) => {
		store.save('w', 'root', [user('coordinate')]);

		for (const lead of ['api', 'docs']) {
			const id = lead + '-worker';
			store.save_agent('w', 'root', lead, lead, [user('lead')]);
			store.save_agent(
				'w',
				lead,
				id,
				'reviewer',
				[user(lead)],
				lead + '-call',
			);
			store.save_agent('w', lead, id, 'reviewer', [
				user(lead),
				answer('done'),
			]);
			store.mailbox.save('w', lead, {
				id: 'm1',
				time: 1,
				from: 'reviewer',
				to: 'coordinator',
				kind: 'result',
				text: lead,
				deliveries: [{ recipient: 'coordinator', outcome: 'inbox' }],
			});
		}

		using other = open_history_database(db.filename);
		const restored = open_history(other);
		expect(restored.agents('w', 'root').map((a) => a.id)).toEqual([
			'api',
			'docs',
		]);
		expect(restored.mailbox.load('w', 'root')).toEqual([]);

		for (const lead of ['api', 'docs']) {
			const id = lead + '-worker';
			expect(restored.agents('w', lead)).toMatchObject([
				{ id, name: 'reviewer', call: lead + '-call' },
			]);
			expect(restored.saved_agent('w', id)?.parent).toBe(lead);
			expect(restored.load('w', id)).toEqual([
				user(lead),
				answer('done'),
			]);
			expect(restored.mailbox.load('w', lead)).toMatchObject([
				{ id: 'm1', text: lead, deliveries: [{ outcome: 'inbox' }] },
			]);
		}

		restored.remove('w', 'api');
		expect(restored.mailbox.load('w', 'api')).toEqual([]);
		expect(restored.load('w', 'api-worker')).toBeUndefined();
		expect(restored.load('w', 'docs-worker')).toHaveLength(2);
	});
});

test('append preserves existing turn and message rows, including irregular turn boundaries', () => {
	with_database((store, db) => {
		const history = [
			answer('opening'),
			answer('still opening'),
			user('question'),
			answer('reply'),
		];

		store.save('w', 's', history);

		const rows = db.prepare<
			{ turn_id: number; id: number; turn: number; message: number },
			[]
		>(`SELECT t.id AS turn_id, m.id, t.ordinal AS turn, m.ordinal AS message
			FROM turns t JOIN messages m ON t.id = m.turn_id ORDER BY t.ordinal, m.ordinal`);

		const before = rows.all();
		db.exec(`CREATE TRIGGER no_message_delete BEFORE DELETE ON messages BEGIN SELECT RAISE(ABORT, 'delete'); END;
			CREATE TRIGGER no_message_update BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT, 'update'); END;`);

		const appended = [
			...history,
			answer('more'),
			user('next'),
			user('final'),
		];

		store.save('w', 's', appended);
		const after = rows.all();
		expect(after.slice(0, before.length)).toEqual(before);
		expect(after.map(({ turn, message }) => [turn, message])).toEqual(
			[
				[0, 0],
				[0, 1],
				[1, 0],
				[1, 1],
				[1, 2],
				[2, 0],
				[3, 0],
			],
		);
		expect(store.load('w', 's')).toEqual(appended);
	});
});

test('replacement trims a suffix and atomically rolls back metadata, rows and search on write failure', () => {
	with_database((store, db) => {
		const first = user('unchanged');
		store.save('w', 's', [
			first,
			answer('obsolete'),
			user('discarded'),
		]);
		const kept = [first, answer('replacement')];
		store.save('w', 's', kept);
		expect(store.load('w', 's')).toEqual(kept);

		for (const gone of ['obsolete', 'discarded'])
			expect(store.list('w', gone)).toEqual([]);
		const summary = store.list('w', 'replacement');
		expect(summary).toHaveLength(1);
		db.exec(`CREATE TRIGGER fail_message BEFORE INSERT ON messages WHEN new.text = 'fail'
			BEGIN SELECT RAISE(ABORT, 'forced write failure'); END;`);
		expect(() =>
			store.save('w', 's', [user('provisional'), answer('fail')]),
		).toThrow('forced write failure');
		expect(store.load('w', 's')).toEqual(kept);
		expect(store.list('w', 'replacement')).toEqual(summary);
		expect(store.list('w', 'provisional')).toEqual([]);
	});
});

test('recent and searched sessions break update time ties by newest insertion first', () => {
	using db = open_history_database(':memory:');
	const store = open_history(db);

	for (const id of ['a', 'b', 'c'])
		store.save('w', id, [user('ticket')]);
	db.exec(
		"UPDATE sessions SET updated = CASE id WHEN 'a' THEN 2 ELSE 1 END",
	);

	for (const query of ['', 'ticket']) {
		expect(store.list('w', query).map(({ id }) => id)).toEqual([
			'a',
			'c',
			'b',
		]);
	}
});

test('search finds older sessions by literal prefix terms and title without crossing workspaces', () => {
	using db = open_history_database(':memory:');
	const store = open_history(db);
	{
		store.save('w', 'old', [
			user('ticket'),
			answer('Needle haystack'),
			answer('Needles hay'),
		]);
		store.save('another', 'fresh', [
			user('outside'),
			answer('needle haystack'),
		]);

		for (let i = 0; i < 101; i++)
			store.save('w', `new${i}`, [user('recent')]);
		store.save('w', 'fresh', [user('literal * punctuation')]);
		expect(store.list('w', ' ').some(({ id }) => id === 'old')).toBe(
			false,
		);
		expect(
			store.list('w', '"NEED* hay"').map(({ id }) => id),
		).toEqual(['old']);
		expect(store.list('w', '*').map(({ id }) => id)).toEqual([
			'fresh',
		]);
		expect(store.list('w', 'needle OR missing')).toEqual([]);
		expect(store.list('w', 'recent')).toHaveLength(100);
	}
});
