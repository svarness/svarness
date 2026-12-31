import { open_history, open_history_database } from '@svarness/store';
import { expect, test } from 'vite-plus/test';
import {
	load_ended_agents,
	track_ended_agents,
} from './ended-agents.svelte.ts';

function saved_session() {
	const history = open_history(open_history_database(':memory:'));

	history.save('w', 'c', [
		{ role: 'user', text: 'plan' },
		{ role: 'assistant', text: 'ok' },
	]);
	history.save_agent('w', 'c', 'a1', 'reviewer', [
		{ role: 'user', text: 'check it' },
		{ role: 'assistant', text: 'looks fine' },
	]);

	return history;
}

test('saved conversations have a name and resumable session ID', () => {
	const history = saved_session();
	const [agent, ...rest] = load_ended_agents(history, 'w', 'c');

	expect(rest).toEqual([]);
	expect(agent).toMatchObject({
		name: 'reviewer',
		id: 'a1',
	});
	expect(load_ended_agents(history, 'w', 'none')).toEqual([]);
});

test('resuming lists the ended agents, and a new session or branch clears them', () => {
	const history = saved_session();
	const calls: string[] = [];

	const services: Parameters<typeof track_ended_agents>[0] = {
		resume_session: (id: string) => void calls.push(`resume ${id}`),
		new_session: () => void calls.push('new'),
		branch_session: (turn) => {
			calls.push(`branch ${turn}`);

			return { draft: '', images: [] };
		},
	};

	track_ended_agents(services, history, 'w');
	expect(services.ended_agents?.()).toEqual([]);

	services.resume_session('c');
	expect(services.ended_agents?.().map((a) => a.name)).toEqual([
		'reviewer',
	]);

	services.new_session();
	expect(services.ended_agents?.()).toEqual([]);

	services.resume_session('c');
	services.branch_session(0);
	expect(services.ended_agents?.()).toEqual([]);
	expect(calls).toEqual(['resume c', 'new', 'resume c', 'branch 0']);
});

test('hiding survives resume without hiding a sibling or removing the agent from recall and history', () => {
	const history = saved_session();
	history.save('w', 'other', [
		{ role: 'user', text: 'second coordinator' },
	]);
	history.save_agent('w', 'other', 'other-agent', 'reviewer', [
		{ role: 'user', text: 'another task' },
	]);

	const services: Parameters<typeof track_ended_agents>[0] = {
		resume_session() {},
		new_session() {},
		branch_session: () => ({ draft: '', images: [] }),
	};

	track_ended_agents(services, history, 'w');
	services.resume_session('c');

	expect(services.ended_agents!()[0].hide()).toBe(true);
	expect(services.ended_agents!()).toEqual([]);
	services.resume_session('other');
	expect(services.ended_agents!().map((row) => row.name)).toEqual([
		'reviewer',
	]);
	services.resume_session('c');
	expect(services.ended_agents!()).toEqual([]);
	expect(
		history.search_messages('w', 'other', 'looks', 10)[0],
	).toMatchObject({ session_id: 'a1', agent: 'reviewer' });
	expect(services.agent_archive!.list('c')).toEqual([
		{ id: 'a1', name: 'reviewer', status: 'ended' },
	]);
});

test('an agent resumes as a session, unless it is still running', () => {
	const history = saved_session();
	const calls: string[] = [];
	let running = true;

	const services: Parameters<typeof track_ended_agents>[0] = {
		resume_session: (id: string) => void calls.push(id),
		new_session() {},
		branch_session: () => ({ draft: '', images: [] }),
	};

	track_ended_agents(services, history, 'w', (id) =>
		running && id === 'a1' ? 'running' : undefined,
	);
	expect(() => services.resume_session('a1')).toThrow(
		'Agent reviewer is still running.',
	);
	running = false;
	services.resume_session('a1');
	expect(services.ended_agents?.()).toEqual([]);
	expect(calls).toEqual(['a1']);
});

test('history reports an idle agent without treating it as ended', () => {
	const history = saved_session();

	const services: Parameters<typeof track_ended_agents>[0] = {
		resume_session() {},
		new_session() {},
		branch_session: () => ({ draft: '', images: [] }),
	};

	track_ended_agents(services, history, 'w', (id) =>
		id === 'a1' ? 'idle' : undefined,
	);
	services.resume_session('c');
	expect(services.ended_agents?.()).toEqual([]);
	expect(services.agent_archive?.list('c')[0]?.status).toBe('idle');
	expect(history.agents('w', 'c')[0]?.panel_hidden).toBe(0);
});
