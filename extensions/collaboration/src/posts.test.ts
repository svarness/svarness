import { expect, test, vi } from 'vite-plus/test';
import { receive_pending } from './delivery.ts';
import { room_plan } from './plan/index.ts';
import { room_fixture } from './room/fixture.ts';
import { everyone } from './store/db.ts';
import { store_fixture } from './store/fixture.ts';
import type { PlanChange } from './types.ts';

function posts_fixture() {
	const fixture = store_fixture((text) =>
		text.replaceAll('sample', '***'),
	);

	const { first, room, peer, agent } = fixture;
	first.invite(room.id, peer);
	first.invite(room.id, agent);

	return fixture;
}

test('posting checks current members, direct aliases and the reply room before queuing', () => {
	const { first, open, room, lead, peer, agent } = posts_fixture();
	const second = open();
	const other = second.create('private', lead);
	const parent = second.post(other.id, lead.id, everyone, 'note', []);
	second.remove(room.id, agent.id);

	expect(() =>
		first.post(room.id, agent.id, peer.alias, 'hello', [peer.id]),
	).toThrow('Sender');
	expect(() =>
		first.post(room.id, lead.id, everyone, 'hello', [
			peer.id,
			agent.id,
		]),
	).toThrow('membership');
	expect(() =>
		first.post(room.id, lead.id, agent.alias, 'hello', [peer.id]),
	).toThrow('membership');
	expect(() =>
		first.post(room.id, lead.id, peer.alias, 'hello', []),
	).toThrow('one recipient');
	expect(() =>
		first.post(room.id, lead.id, peer.alias, 'reply', [peer.id], {
			reply_to: parent.id,
		}),
	).toThrow('Reply');
	expect(second.history(room.id)).toEqual([]);
	expect(second.pending(peer.id)).toEqual([]);
});

test('offline recipients claim independently and only an unconfirmed delivery can be retried', () => {
	const { first, open, room, lead, peer, agent } = posts_fixture();

	const post = first.post(room.id, lead.id, '@all', 'sample', [
		peer.id,
		agent.id,
		peer.id,
	]);

	first.close();
	const second = open();
	const third = open();
	expect(post).toMatchObject({
		author: lead.alias,
		target: everyone,
		text: '***',
	});
	expect(second.pending(peer.id)).toEqual([post]);
	expect(third.pending(peer.id)).toEqual([post]);
	expect(second.claim(peer.id, post.id)).toBe(true);
	expect(third.claim(peer.id, post.id)).toBe(false);
	expect(third.pending(peer.id)).toEqual([]);
	second.settle(peer.id, post.id, 'pending');
	expect(third.claim(peer.id, post.id)).toBe(true);
	third.settle(peer.id, post.id, 'delivered');
	second.settle(peer.id, post.id, 'pending');
	expect(second.claim(agent.id, post.id)).toBe(true);
	second.settle(agent.id, post.id, 'failed');
	second.close();
	third.close();

	const last = open();
	expect(last.pending(peer.id)).toEqual([]);
	expect(last.pending(agent.id)).toEqual([]);
	expect(last.history(room.id)).toEqual([post]);
	last.remove(room.id, peer.id);
	last.remove(room.id, agent.id);
	expect(last.outcomes(post.id)).toEqual([
		{ recipient: peer.id, state: 'delivered' },
		{ recipient: agent.id, state: 'failed' },
	]);
});

test('removal cancels only the member’s room inbox and preserves authored replies', () => {
	const { first, open, room, lead, peer, agent } = posts_fixture();
	const other = first.create('private', lead);
	first.invite(other.id, agent);
	first.select(agent.id, room.id);

	const direct = (id: string) =>
		first.post(id, lead.id, '@' + agent.alias, 'ready?', [agent.id]);

	const post = direct(room.id);
	const independent = direct(other.id);
	const second = open();
	expect(post.target).toBe(agent.alias);
	expect(second.pending(agent.id)).toEqual([post, independent]);
	expect(second.lookup(peer.id, independent.id)).toBeUndefined();
	expect(
		second.lookup(agent.id, post.id.slice(0, 8)),
	).toBeUndefined();
	expect(second.lookup(agent.id, post.id)).toEqual(post);

	const reply = second.post(
		room.id,
		agent.id,
		lead.alias,
		'yes',
		[lead.id],
		{ reply_to: post.id },
	);

	first.remove(room.id, agent.id);
	expect(second.lookup(agent.id, post.id)).toBeUndefined();
	expect(second.active(agent.id)).toBeUndefined();
	expect(second.pending(agent.id)).toEqual([independent]);
	expect(second.claim(agent.id, post.id)).toBe(false);
	expect(second.pending(lead.id)).toEqual([reply]);
	expect(reply).toMatchObject({
		sender: agent.id,
		author: agent.alias,
		reply_to: post.id,
	});
	expect(second.history(room.id)).toEqual([post, reply]);
	expect([...second.room_outcomes(room.id).keys()]).toEqual([
		reply.id,
	]);
	first.delete(room.id);
	expect(second.pending(lead.id)).toEqual([]);
	expect(second.history(room.id)).toEqual([]);
	expect(second.history(other.id)).toEqual([independent]);
});

test('plan edits compare the latest room version, ignoring ordinary posts and rejecting stale work', () => {
	const { first, open, room, lead, peer } = posts_fixture();
	const second = open();
	const other = second.create('private', lead);
	const goal: PlanChange = { kind: 'goal', depends: [] };
	const initial = { update: { change: goal } };

	const original = first.post(
		room.id,
		lead.id,
		'goal',
		'sample',
		[],
		initial,
	);

	expect(original.text).toBe('***');
	expect(() =>
		second.post(
			room.id,
			peer.id,
			'goal',
			'stale',
			[lead.id],
			initial,
		),
	).toThrow('shared data changed');
	const plan = room_plan(second.history(room.id));
	expect(plan.base).toBe(original.id);

	const update = {
		base: plan.base,
		change: { ...goal, item: original.id },
	};

	const note = first.post(room.id, lead.id, everyone, 'note', []);

	const edit = first.post(
		room.id,
		lead.id,
		'goal',
		'revision',
		[peer.id],
		{ update },
	);

	expect(() =>
		second.post(room.id, peer.id, 'goal', 'conflict', [lead.id], {
			update,
		}),
	).toThrow('shared data changed');
	expect(second.pending(lead.id)).toEqual([]);
	expect(edit.metadata).toEqual(update.change);
	expect(second.pending(peer.id)).toEqual([edit]);
	expect(second.history(other.id)).toEqual([]);
	second.post(other.id, lead.id, 'goal', 'independent', [], initial);
	expect(first.history(room.id)).toEqual([original, note, edit]);
});

test('online dispatch reserves claims before polling and removal defeats late receipts', () => {
	const { first, open, room, lead, peer, agent } = posts_fixture();
	const second = open();
	const recipients = [peer.id, agent.id];

	const post = first.post(
		room.id,
		lead.id,
		everyone,
		'news',
		recipients,
		{ online: new Set(recipients) },
	);

	expect(second.pending(peer.id)).toEqual([]);
	expect(second.claim(peer.id, post.id)).toBe(false);
	first.settle(peer.id, post.id, 'pending');
	expect(second.pending(peer.id)).toEqual([post]);
	second.remove(room.id, agent.id);
	first.settle(agent.id, post.id, 'pending');
	expect(second.outcomes(post.id)).toEqual([
		{ recipient: peer.id, state: 'pending' },
	]);
});

test('local transport keeps the claim until its consumption receipt', async () => {
	const { first, open, room, lead, peer } = posts_fixture();

	const post = first.post(room.id, lead.id, peer.alias, 'sample', [
		peer.id,
	]);

	const { host } = room_fixture();
	const recipient = { ...host, self: () => peer, store: open() };
	await receive_pending(recipient);
	const [[, text, , receipt]] = vi.mocked(host.deliver).mock.calls;
	expect(text).toContain('***');
	receipt!('queued');
	expect(first.outcomes(post.id)).toEqual([
		{ recipient: peer.id, state: 'claimed' },
	]);
	receipt!('inbox');
	expect(host.record).toHaveBeenCalledWith(
		peer.id,
		post,
		peer.id,
		'inbox',
	);
	expect(first.outcomes(post.id)).toEqual([
		{ recipient: peer.id, state: 'delivered' },
	]);
});
