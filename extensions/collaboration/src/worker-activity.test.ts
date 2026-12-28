import { randomUUID } from 'node:crypto';
import type { ExtensionFeedRow, ExtensionJson } from 'svarness';
import { expect, test, vi } from 'vite-plus/test';
import { plan_tools } from './plan/tools.ts';
import { room_feed } from './room/feed.ts';
import { room_fixture } from './room/fixture.ts';
import { worker_activity } from './worker-activity.ts';

async function setup() {
	const fixture = room_fixture();
	const { host, room, store, life } = fixture;
	const [owner, peer] = room.members;
	const activity = worker_activity();

	const question = store.post(
		room.id,
		peer.id,
		'question',
		'Which date?',
		[],
		{
			update: {
				change: { kind: 'question', owner: owner.id, depends: [] },
			},
		},
	);

	const task = store.post(
		room.id,
		peer.id,
		'task',
		'Check release',
		[],
		{
			update: {
				base: question.id,
				change: {
					kind: 'task',
					owner: owner.id,
					depends: [question.id],
				},
			},
		},
	);

	vi.mocked(store.post).mockClear();

	async function inspect(item?: string, self = owner) {
		const [plan] = plan_tools(
			{ ...host, self: () => self },
			activity.reference,
		);

		const result = await plan.run(
			{ room: room.id, ...(item && { item }) },
			life.signal,
		);

		expect(result.is_error).toBeFalsy();

		return JSON.parse(result.text);
	}

	const { activity_ref: ref } = await inspect(task.id);
	const run = randomUUID();

	const emit = (state: string, id = run) =>
		activity.receive(host, { ref, run: id, state });

	return {
		...fixture,
		owner,
		peer,
		activity,
		question,
		task,
		inspect,
		ref,
		run,
		emit,
	};
}

test('only the assigned owner gets a reference; reading and unbound events publish nothing', async () => {
	const {
		host,
		peer,
		activity,
		task,
		question,
		inspect,
		ref,
		run,
		store,
	} = await setup();

	expect(ref).toEqual(expect.any(String));
	expect((await inspect(task.id)).activity_ref).toBe(ref);
	expect(await inspect(task.id, peer)).not.toHaveProperty(
		'activity_ref',
	);
	expect(await inspect(question.id)).not.toHaveProperty(
		'activity_ref',
	);
	expect(JSON.stringify(await inspect())).not.toContain(ref);

	const invalid: ExtensionJson[] = [
		null,
		{},
		{ ref, run, state: 'private' },
		{ ref, run: 'bad', state: 'started' },
		{ ref: randomUUID(), run, state: 'started' },
	];

	for (const event of invalid) activity.receive(host, event);
	expect(store.post).not.toHaveBeenCalled();
});

test.each(['finished', 'failed', 'stopped'])(
	'a worker that %s leaves exactly two passive replies without verifying its task',
	async (outcome) => {
		const {
			host,
			room,
			posts,
			task,
			emit,
			inspect,
			store,
			ref,
			run,
			activity,
		} = await setup();

		emit(outcome);
		activity.receive(host, {
			ref,
			run,
			state: 'started',
			name: 'private name',
			text: 'private content',
		});
		emit('started');
		emit(outcome);
		emit('failed');
		emit('started');
		const replies = posts.slice(2);
		expect(replies.map((post) => post.text)).toEqual([
			'Worker started.',
			'Worker ' + outcome + '.',
		]);

		for (const reply of replies) expect(reply.reply_to).toBe(task.id);

		for (const args of vi.mocked(store.post).mock.calls)
			expect(args[4]).toEqual([]);
		expect(host.deliver).not.toHaveBeenCalled();
		expect(store.pending).not.toHaveBeenCalled();
		const plan = await inspect(task.id);
		expect(plan.version).toBe(task.id);
		expect(plan.history).toEqual([task, ...replies]);
		expect(JSON.stringify(replies)).not.toMatch(/private|verified/);
		expect(JSON.stringify(replies)).not.toContain(ref);
		expect(JSON.stringify(replies)).not.toContain(run);
		let rows: readonly ExtensionFeedRow[] = [];
		room_feed(store, room, (show) => {
			show(room);

			return () => {};
		}).subscribe((next) => {
			rows = next ?? [];
		});
		expect(rows[0].label.startsWith('Worker ' + outcome + '.')).toBe(
			true,
		);
		expect(rows[0].detail).toContain('Check release');
		expect(rows[2].label).toContain('assigned');
	},
);

test('independent runs share a task reference until a dependency changes', async () => {
	const {
		store,
		room,
		task,
		owner,
		question,
		emit,
		inspect,
		ref,
		posts,
	} = await setup();

	emit('started');
	const other = randomUUID();
	emit('started', other);
	emit('finished', other);

	const changed = store.post(
		room.id,
		owner.id,
		'decision',
		'Friday',
		[],
		{
			update: {
				base: task.id,
				change: { kind: 'decision', item: question.id, depends: [] },
			},
		},
	);

	emit('finished');
	emit('started', randomUUID());
	expect(posts).toHaveLength(6);
	const current = await inspect(task.id);
	expect(current.review.id).toBe(changed.id);
	expect(current.activity_ref).not.toBe(ref);
});

test.each(['removal', 'switch', 'abort', 'reassign'])(
	'ignore late signals after %s',
	async (change) => {
		const { host, store, room, task, life, peer, emit } =
			await setup();

		emit('started');

		if (change === 'removal') {
			const owner = host.self();
			host.self = () => owner;
			room.members.shift();
		} else if (change === 'switch')
			host.lifetime = () => new AbortController().signal;
		else if (change === 'abort') life.abort();
		else
			store.post(room.id, peer.id, 'task', 'Take over', [], {
				update: {
					base: task.id,
					change: {
						kind: 'task',
						item: task.id,
						owner: peer.id,
						depends: [],
					},
				},
			});
		vi.mocked(store.post).mockClear();
		emit('finished');
		expect(store.post).not.toHaveBeenCalled();
	},
);
