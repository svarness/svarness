import type { ObservabilityReports } from '@svarness/domain';
import { redact_text } from '@svarness/local';
import { request_event } from '@svarness/store/testing';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { open_test_session } from '../test/session.ts';
import { bind_dashboard } from './index.ts';

test('dashboard searches masked titles, IDs, workspace paths and models before limiting sessions', async () => {
	const { chat, session, stores, close } = open_test_session();
	onTestFinished(close);
	const { services } = session;
	const log = stores.observability;
	const secret = 'hidden-credential';
	log.redact = (text) => redact_text(text, [secret]).text;
	stores.history.set_title('/client', 'alpha', `Draft ${secret}`);
	stores.history.save('/server', 'beta', [
		{ role: 'user', text: 'private prompt' },
	]);

	for (const [workspace, session_id, model, ended_at] of [
		['/client', 'alpha', 'small', 10],
		['/server', 'beta', 'large', 20],
	] as const) {
		log.record(
			{ workspace, session_id },
			0,
			request_event(ended_at - 1, ended_at, {
				model,
				input_tokens: 1,
				output_tokens: 1,
			}),
		);
	}

	log.flush();
	let reports!: ObservabilityReports;

	const stop = bind_dashboard(
		chat,
		services,
		stores,
		async (readers) => {
			reports = readers.observability;

			return { url: 'http://localhost', stop() {} };
		},
	);

	onTestFinished(stop);
	await services.dashboard!();

	const range = { from: 0, to: 30 };

	const find = (search: string, workspace?: string) =>
		reports.sessions(range, { search, workspace, limit: 1 }).sessions;

	for (const search of [
		' Draft ',
		'redacted',
		'LPH',
		'lient',
		'SMALL',
	])
		expect(find(search), search).toMatchObject([
			{ session_id: 'alpha', title: 'Draft [REDACTED:Known Secret]' },
		]);
	expect(find('')).toMatchObject([{ session_id: 'beta' }]);
	expect(find('draft', '/server')).toEqual([]);

	for (const search of [secret, 'private', '%'])
		expect(find(search), search).toEqual([]);
});
