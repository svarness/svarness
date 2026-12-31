import { expect, test } from 'vite-plus/test';
import {
	open_observability,
	open_observability_database,
} from './index.ts';

const redact = (text: string) => text;
const label = { suite: 's', case_name: 'c', attempt: 1, model: 'm' };

test('only link eval sessions with events still in the log', () => {
	using db = open_observability_database(':memory:');
	const log = open_observability(db, { redact });

	for (const session_id of ['recorded', 'missing'])
		log.label_eval_run({
			...label,
			eval_run_id: 'trial',
			session_id,
		});

	for (const session_id of ['recorded', 'ordinary'])
		log.record({ workspace: '/w', session_id }, 0, {
			type: 'tool_start',
			name: 'read',
			call_id: 'a',
		});
	expect([...log.eval_sessions()]).toEqual(['recorded']);
});

test('eval_runs has the expected columns', () => {
	using fresh = open_observability_database(':memory:');
	open_observability(fresh, { redact });

	const columns = fresh
		.prepare('SELECT name FROM pragma_table_info(?)')
		.values('eval_runs');

	expect(columns.flat()).toEqual([
		'session_id',
		'eval_run_id',
		'suite',
		'case_name',
		'attempt',
		'model',
		'started_at',
	]);
});

test.each([0, 1])(
	'eval label retention with a %i-day age limit',
	(days) => {
		let time = 1_000_000_000_000;
		using db = open_observability_database(':memory:');

		const store = open_observability(db, {
			redact,
			now: () => time,
			days,
		});

		const run = { ...label, eval_run_id: 'r' };
		store.label_eval_run({ ...run, session_id: 'a' });
		time += 400 * 86_400_000;
		store.label_eval_run({ ...run, session_id: 'b' });
		store.prune();

		expect(
			db
				.prepare(
					'SELECT session_id FROM eval_runs ORDER BY session_id',
				)
				.values(),
		).toEqual(days ? [['b']] : [['a'], ['b']]);
	},
);
