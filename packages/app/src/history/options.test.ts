import { expect, onTestFinished, test } from 'vite-plus/test';
import { track_ended_agents } from '../agent/ended-agents.svelte.ts';
import { open_test_session } from '../test/session.ts';
import { HistoryFlow } from './flow.svelte.ts';
import { history_options } from './options.ts';

test('history nests saved agents under their parents and resumes a descendant by ID', () => {
	const { chat, stores, session, close } = open_test_session();
	onTestFinished(close);
	const { services } = session;
	const { workspace } = services;
	const { history } = stores;
	const prompt = (text: string) => [{ role: 'user' as const, text }];

	history.save(workspace, 'root', prompt('Plan'));
	history.branch(workspace, 'root', null, 'fork', prompt('Review'));
	history.save_agent(workspace, 'fork', 'a', 'lead', prompt('Check'));
	history.save_agent(workspace, 'a', 'b', 'scout', prompt('Inspect'));
	history.save_agent(workspace, 'fork', 'c', 'scout', prompt('Test'));
	history.hide_agent(workspace, 'fork', 'a');
	track_ended_agents(services, history, workspace);

	const rows = history_options(services);
	expect(rows.map(({ label }) => label)).toEqual([
		'Plan',
		'↳ Review (fork)',
		'    ↳ Agent lead',
		'      ↳ Agent scout',
		'    ↳ Agent scout',
	]);

	const flow = new HistoryFlow({
		services: () => services,
		close() {},
	});

	history.save_agent(
		workspace,
		'fork',
		'second',
		'scout',
		prompt('Other'),
	);
	expect(
		history_options(services)
			.slice(-2)
			.map((row) => row.label),
	).toEqual(['    ↳ Agent scout (c)', '    ↳ Agent scout (second)']);

	flow.open(rows[3]);
	expect(services.current_session()).toBe('b');
	expect(chat.messages.map((m) => m.text)).toEqual(['Inspect']);
	flow.search('Review');
	expect(flow.sessions[2]).toEqual({
		id: 'b',
		label: '    ↳ Agent scout',
		description: 'ended • current',
	});
});
