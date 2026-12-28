import type { ExtensionFeedRow } from 'svarness';
import { expect, test, vi } from 'vite-plus/test';
import { plan_tools } from '../plan/tools.ts';
import { shared_report } from '../report.ts';
import type {
	ChannelOutcome,
	RoomParticipant,
	RoomPost,
} from '../types.ts';
import { room_feed, type RoomWatch } from './feed.ts';
import { room_fixture } from './fixture.ts';

function channel() {
	const { room, posts, store, host } = room_fixture();

	function post(
		id: string,
		text: string,
		reply_to?: string,
		sender = 'lead',
	): RoomPost {
		return {
			id,
			room: room.id,
			author: sender,
			sender,
			target: 'all',
			text,
			reply_to,
			time: new Date(2026, 1, 1, 9, 30).getTime(),
		};
	}

	const outcomes = new Map<string, ChannelOutcome[]>();
	const live = new Map<string, RoomParticipant>();
	const stop = vi.fn();
	let refresh!: Parameters<RoomWatch>[0];
	let rows: readonly ExtensionFeedRow[] | undefined;
	vi.mocked(store.room_outcomes).mockReturnValue(outcomes);

	const feed = room_feed(
		store,
		room,
		(listener) => {
			refresh = listener;
			listener(room);

			return stop;
		},
		{ self: 'lead', live: () => live },
	);

	const close = feed.subscribe((next) => {
		rows = next;
	});

	return {
		room,
		posts,
		post,
		outcomes,
		live,
		close,
		stop,
		host,
		read(current = room) {
			refresh(current);

			return rows;
		},
	};
}

test('presence refreshes without posts and closes on a room switch', () => {
	const view = channel();
	const { room } = view;
	const [members] = view.read()!;
	expect(members.detail).toContain('@api: session │ disconnected');
	view.live.set('api', { ...room.members[1], name: 'Private title' });
	const [online] = view.read()!;
	expect(online.id).toBe(members.id);
	expect(online.label).toContain('2/3 online');
	expect(view.host.store.pending).not.toHaveBeenCalled();
	expect(view.host.deliver).not.toHaveBeenCalled();
	expect(online.detail).not.toContain('Private title');
	expect(view.read({ ...room, id: 'another' })).toBeUndefined();
	view.close();
	expect(view.stop).toHaveBeenCalledOnce();
});

test('two assignments show delivery and reports without extra posts or inbox reads', async () => {
	const { host, room, live, outcomes, posts, read } = channel();
	const { store } = host;
	const [, assign] = plan_tools(host);
	const signal = host.lifetime();
	const [, api, client] = room.members;

	for (const owner of [api, client]) {
		const saved = await assign.run(
			{
				room: room.id,
				owner: owner.id,
				task: 'Check ' + owner.alias,
			},
			signal,
		);

		expect(saved.is_error).toBeFalsy();
	}

	const [first, second] = posts;
	outcomes.set(first.id, [
		{ recipient: client.id, state: 'failed' },
		{ recipient: api.id, state: 'pending' },
	]);
	outcomes.set(second.id, [
		{ recipient: client.id, state: 'queued' },
	]);
	live.set(client.id, { ...client, name: 'Private title' });
	const [summary, docs, backend] = read()!;
	expect(summary.label).toContain('2 assigned  2/3 online');
	expect(docs.label).toContain('@client │ assigned • notice queued');
	expect(backend.label).toContain('@api │ assigned • notice pending');
	live.set(api.id, api);
	outcomes.set(first.id, [{ recipient: api.id, state: 'delivered' }]);
	expect(read()![2].label).toContain(
		'@api │ assigned • notice delivered',
	);
	const [, , report] = plan_tools({ ...host, self: () => api });

	const result = await report.run(
		{
			room: room.id,
			task: first.id,
			version: first.id,
			status: 'blocked',
			summary: 'Need a decision',
		},
		signal,
	);

	expect(result.is_error).toBeFalsy();
	posts.push({
		...first,
		room: 'two',
		id: 'elsewhere',
		text: 'Other room',
	});
	const updated = read()!;
	expect(updated.map((row) => row.id)).toEqual([
		summary.id,
		posts[2].id,
		docs.id,
		backend.id,
	]);
	expect(updated[0].label).toContain('1 blocked');
	expect(updated[3].label).toContain('@api │ blocked: Check api');
	expect(updated[2].label).toBe(docs.label);
	expect(JSON.stringify(updated)).not.toMatch(
		/Private title|Other room/,
	);
	expect(read()).toEqual(updated);
	expect(store.post).toHaveBeenCalledTimes(3);
	expect(store.pending).not.toHaveBeenCalled();
	expect(store.claim).not.toHaveBeenCalled();
	expect(
		vi.mocked(host.deliver).mock.calls.map(([member]) => member.id),
	).toEqual([api.id, client.id, room.coordinator]);
});

test('removal and a reused alias do not transfer work or delivery to the replacement', () => {
	const { post, posts, room, read, outcomes } = channel();
	posts.push({
		...post('job', 'Review'),
		metadata: { kind: 'task', owner: 'api', depends: [] },
	});
	outcomes.set('job', [{ recipient: 'api', state: 'queued' }]);
	room.members[1] = { ...room.members[1], id: 'new' };
	const [overview, task] = read()!;
	expect(task.label).toContain('Former member api');
	expect(task.label).not.toContain('@api');
	expect(task.detail).toContain(
		'Delivery to Former member api: queued',
	);
	expect(overview.detail).not.toContain(
		'Assignment delivery: queued',
	);
});

test('newest posts keep their IDs and linked threads grow across unrelated broadcasts', () => {
	const { post, posts, outcomes, read } = channel();
	posts.push(
		post('question', 'Ready?'),
		post('notice', 'Release\nDetails'),
	);
	outcomes.set('notice', [{ recipient: 'api', state: 'pending' }]);
	const [, notice, question] = read()!;
	expect(notice.label).toContain('@all');
	expect(notice.label).not.toContain('Details');
	expect(notice.detail).toContain('@api: pending');
	expect(notice.detail).toContain('Details');
	expect(question.label).toContain('09:30 @lead │ Open • Passive');
	expect(question.label + question.detail).not.toContain('@all');
	posts.push({ ...post('reply', 'Yes', question.id), target: 'api' });
	outcomes.set('reply', [{ recipient: 'api', state: 'queued' }]);
	const [, reply, other, original] = read()!;
	expect([reply.id, other.id, original.id]).toEqual([
		'reply',
		notice.id,
		question.id,
	]);
	expect(reply.label).toContain('Reply • Addressed to @api');
	expect(original.label).not.toContain('Open');
	expect(original.detail).toBe(reply.detail);
	expect(original.detail).toMatch(
		/Ready\?[\s\S]+reply to question: Yes/,
	);
	expect(original.detail).not.toContain('Release\nDetails');
});

test('a proposal leaves the shared question open until the saved decision', () => {
	const { post, posts, read } = channel();
	posts.push(
		{
			...post('q', 'Choose a date'),
			metadata: { kind: 'question', owner: 'api', depends: [] },
		},
		post('proposal', 'Tuesday', 'q'),
	);
	const [members, proposal, question] = read()!;
	expect(members.detail).toContain('@api: Choose a date');
	expect(question.label).toContain('Open │ @api: Choose a date');
	expect(proposal.label).toContain('Reply');
	posts.push({
		...post('choice', 'Tuesday', 'proposal'),
		metadata: { kind: 'decision', item: 'q', depends: [] },
	});
	const [updated, decision, , resolved] = read()!;
	expect(updated.label).toContain('Open questions: 0');
	expect(decision.label).toContain('Plan › decision');
	expect(resolved.label).not.toContain('Open');
	expect(resolved.detail).toContain('reply to proposal');
});

test('only a directed report displays a recipient and the overview follows the latest report', () => {
	const { post, posts, outcomes, read } = channel();
	posts.push(
		{
			...post('task', 'Check'),
			metadata: { kind: 'task', depends: [] },
		},
		{
			...post('first', 'Waiting', 'task'),
			metadata: {
				kind: 'task',
				item: 'task',
				report: 'blocked',
				depends: [],
			},
		},
		{
			...post('next', 'Passed\nEvidence: test output', 'task'),
			metadata: {
				kind: 'task',
				item: 'task',
				report: 'verified',
				notify: 'api',
				depends: [],
			},
		},
	);
	outcomes.set('next', [{ recipient: 'api', state: 'delivered' }]);
	const [members, next, first] = read()!;
	expect(first.label).toContain('blocked • Passive');
	expect(next.label).toContain('verified • Addressed');
	expect(next.detail).toContain('Delivery to @api: delivered');
	expect(members.detail).toContain('Last report: verified │ Passed');
	expect(members.detail).not.toContain('Waiting');
	expect(members.detail).not.toContain('Evidence:');
	expect(next.detail).toContain('Evidence: test output');
	expect(next.detail).toContain('File list unavailable');
	expect(next.detail).toContain('Check results unavailable');
});

test('a changed decision marks the prior verification for review without losing its evidence', () => {
	const { post, posts, read, outcomes } = channel();
	posts.push(
		{
			...post('format', 'Which format?'),
			metadata: { kind: 'question', depends: [] },
		},
		{
			...post('task', 'Update parser'),
			metadata: { kind: 'task', owner: 'api', depends: ['format'] },
		},
		{
			...post(
				'check',
				'Verified\nEvidence: parser test',
				'task',
				'api',
			),
			metadata: {
				kind: 'task',
				item: 'task',
				owner: 'api',
				report: 'verified',
				depends: ['format'],
			},
		},
	);
	outcomes.set('task', [{ recipient: 'api', state: 'delivered' }]);
	const [initial, before, original] = read()!;
	expect(initial.label).toContain('1 verified');
	expect(original.label).toMatch(/^@api │ verified/);
	expect(before.label).toMatch(/^@api │ verified/);
	posts.push({
		...post('choice', 'Use JSON', 'format'),
		metadata: { kind: 'decision', item: 'format', depends: [] },
	});
	outcomes.set('choice', [{ recipient: 'api', state: 'pending' }]);
	const [overview, , report, task] = read()!;
	expect(report.id).toBe(before.id);
	expect(overview.label).toContain('1 review');
	expect(overview.label).not.toContain('verified');
	expect(task.label).toContain('@api │ review • notice pending');
	expect(overview.detail).toContain('Review delivery: pending');
	expect(report.detail).toBe(task.detail);
	expect(report.detail).toContain(
		'Task task │ Owner: @api │ Version: choice',
	);
	expect(report.detail).toContain('Decision format: Use JSON');
	expect(report.detail).toContain('Evidence: parser test');
	expect(overview.detail).toMatch(
		/Review after choice: Use JSON\s+Previous report: verified/,
	);
	expect(overview.detail).not.toContain('Last report: verified');
});

test('two sessions in one checkout see only the files and checks shared on each thread', () => {
	const { post, posts, read, host } = channel();

	for (const owner of ['api', 'client']) {
		const task = owner + '-job';

		const { text, shared } = shared_report(
			{
				summary: 'Testing',
				files: [owner + '.ts'],
				checks: [
					{ name: owner + ' unit', result: 'passed' },
					{ name: owner + ' integration', result: 'failed' },
				],
			},
			'progress',
		);

		posts.push(
			{
				...post(task, 'Test ' + owner),
				metadata: { kind: 'task', owner, depends: [] },
			},
			{
				...post(owner, text, task, owner),
				metadata: {
					kind: 'task',
					item: task,
					owner,
					report: 'progress',
					shared,
					depends: [],
				},
			},
		);
	}

	const [overview, client, , api] = read()!;
	expect(overview.detail).toContain('Owner: @api │ Test api');
	expect(overview.detail).toContain('Owner: @client │ Test client');
	expect(overview.detail + api.label + client.label).not.toMatch(
		/\.ts|unit|integration/,
	);
	expect(api.detail).toContain('api.ts');
	expect(api.detail).toContain('passed: api unit');
	expect(api.detail).toContain('failed: api integration');
	expect(api.detail).not.toMatch(/client|unavailable/);
	expect(client.detail).toContain('client.ts');
	expect(client.detail).not.toContain('api');
	expect(host.store.pending).not.toHaveBeenCalled();
	expect(host.deliver).not.toHaveBeenCalled();
});
