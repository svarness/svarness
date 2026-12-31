import { expect, test } from 'vite-plus/test';
import { threads } from '../room/discussion.ts';
import type { PlanChange, RoomPost, RoomRecord } from '../types.ts';
import { plan_recipients, plan_rows, room_plan } from './index.ts';

const room: RoomRecord = {
	id: 'room',
	name: 'release',
	coordinator: 'lead',
	members: ['lead', 'review', 'replacement'].map((id) => ({
		id,
		kind: 'session',
		workspace: '/project',
		name: id,
		alias: id === 'replacement' ? 'api' : id,
	})),
};

function update(id: string, metadata: PlanChange): RoomPost {
	return {
		id,
		metadata,
		room: room.id,
		author: 'lead',
		sender: 'lead',
		text: id,
		time: 1,
		target: metadata.kind,
		reply_to: metadata.item,
	};
}

test('a decision flags indirect dependencies without reassigning work to a reused alias', () => {
	const question = update('API?', { kind: 'question', depends: [] });

	const build = update('Build', {
		kind: 'task',
		owner: 'former',
		depends: [question.id],
	});

	const docs = update('Document', {
		kind: 'task',
		owner: 'review',
		depends: [build.id],
	});

	const posts = [question, build, docs];

	const decision = update('v2', {
		kind: 'decision',
		item: question.id,
		depends: [],
	});

	const { items } = room_plan(posts);
	expect(plan_recipients(items, decision.metadata!, 'lead')).toEqual(
		new Set(['former', 'review']),
	);
	posts.push(decision);
	const rows = plan_rows(room, posts);
	expect(rows[1].label).toContain('Review │ Former member');
	expect(rows[2].label).toContain('Review │ @review');
	expect(threads(posts)[0]).toEqual([question, decision]);
	posts.push(
		update('Document v2', { ...docs.metadata!, item: docs.id }),
	);
	expect(room_plan(posts).review.has(docs.id)).toBe(false);
});
