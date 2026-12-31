import * as v from 'valibot';
import { expect, test, vi } from 'vite-plus/test';
import type { Attempt, ScriptedSession } from './attempt.ts';
import {
	compare_offline,
	eval_command,
	preview_comparison,
} from './extension.ts';
import { work_metrics, type Work } from './metrics.ts';

const signal = new AbortController().signal;

test('preview matches the offline matrix without consulting a session or replay', async () => {
	const text = (await eval_command('compare preview 3', { signal }))
		.sections[0].text;

	expect(text).toBe(preview_comparison(3));
	expect(text).toContain('24 attempts');
	expect(text).toContain('2 leads with 1 private worker each');
	expect(text).toContain('no model calls');
	expect(
		(await eval_command('compare run', { signal })).actions?.[0]
			.command,
	).toContain('/eval compare preview');
});

// Script the public session boundary, not the Agents scheduler. Work starts
// on delivery and completes on wait; a serialized dispatcher has no overlap.
function fixture({ pattern, expected }: Attempt) {
	const files = new Map<string, string>();
	const work: Work[] = [];
	const names = new Set<string>();
	const leads = new Set<string>();
	const active = new Set<string>();
	const assigned: string[] = [];
	const invited = new Set<string>();
	let clock = 0;
	let decision = '';

	const agents: ScriptedSession['agents'] = {
		async spawn({ name, task }) {
			if (names.has(name)) throw new Error('Unexpected spawn');

			if (
				task ===
				'ready: delegate writes to a private worker named worker'
			)
				leads.add(name);
			else if (task !== 'ready')
				throw new Error('Unexpected initial task');
			names.add(name);

			return 'started';
		},
		async send(name, message) {
			if (!names.has(name)) throw new Error('Wrong recipient');

			const units =
				name === 'solo' ? ['api.txt', 'docs.txt'] : [name + '.txt'];

			const revision = message === 'revision v2' ? 'v2' : 'v1';

			if (
				revision === 'v1' &&
				message !== `write ${name === 'solo' ? 'both' : units[0]} v1`
			)
				throw new Error('Wrong assignment');
			active.add(name);

			for (const unit of units) {
				const actor = leads.has(name) ? name + '/worker' : name;
				work.push({
					actor,
					unit,
					revision,
					start_ms: clock++,
					end_ms: 0,
				});
			}

			return 'queued';
		},
		list: () =>
			Array.from(names, (name) => ({
				name,
				status: active.has(name) ? 'running' : 'idle',
			})),
		async wait() {
			const name = active.values().next().value;

			if (!name) return 'idle';
			active.delete(name);

			for (const row of work) {
				if (row.end_ms || row.actor.split('/')[0] !== name) continue;
				row.end_ms = clock++;
				files.set(row.unit, row.revision);
			}

			return 'one result';
		},
	};

	const call_tool: ScriptedSession['call_tool'] = async (
		name,
		input = {},
	) => {
		if (pattern !== 'shared') throw new Error('Unexpected room call');

		switch (name) {
			case 'room_create':
				return JSON.stringify({ room: 'r', coordinator: 'root' });
			case 'room_invite':
				if (typeof input.member === 'string') {
					invited.add(input.member);

					return '{}';
				}

				return JSON.stringify({
					candidates: Array.from(names, (name) => ({
						name,
						id: 'id-' + name,
						kind: 'agent',
					})),
				});
			case 'room_assign': {
				const member = v.parse(v.string(), input.owner);

				if (!invited.has(member)) throw new Error('Not invited');
				const owner = member.slice(3);
				const task = 'task-' + owner;
				const depends = decision ? [assigned[0] ?? 'decision'] : [];

				if (JSON.stringify(input.depends) !== JSON.stringify(depends))
					throw new Error('Wrong dependency');
				assigned.push(task);
				await agents.send(owner, v.parse(v.string(), input.task));

				return JSON.stringify({ task });
			}

			case 'room_update': {
				if (input.text === 'revision v2') {
					if (input.version !== decision || files.size !== 2)
						throw new Error('Stale revision');

					for (const id of assigned)
						await agents.send(id.slice(5), input.text);
				}

				decision = v.parse(v.string(), input.text);

				return JSON.stringify({
					item: 'decision',
					version: decision,
				});
			}

			case 'room_plan':
				return JSON.stringify({
					items: assigned.map((id) => ({ id, version: decision })),
				});
			default:
				throw new Error('Unknown call');
		}
	};

	return {
		session: { agents, call_tool },
		check: () => ({
			passed:
				files.get('api.txt') === expected &&
				files.get('docs.txt') === expected &&
				(pattern !== 'shared' || assigned.length === 2),
			work,
			concurrency: 2,
		}),
		close: vi.fn(),
	};
}

test('every attempt opens and closes an isolated fixture; revisions and overlap are observed, not assumed', async () => {
	const open = vi.fn(fixture);

	const { runs, summaries, text } = await compare_offline({
		signal,
		attempts: 2,
		open,
	});

	expect(open).toHaveBeenCalledTimes(16);

	for (const result of open.mock.results)
		expect(result.value.close).toHaveBeenCalledOnce();
	expect(summaries).toHaveLength(8);

	for (const run of runs) {
		expect(
			run.passed,
			`${run.case_name}/${run.pattern}: ${run.error}`,
		).toBe(true);
		expect(run.overlap).toBe(run.pattern !== 'solo');
		expect(run.duplicates).toBe(0);
	}

	expect(text).toContain('not model evidence');
	expect(text).toContain('split/solo: 2/2 passed (100.0%)  0 errors');
	expect(text).toContain('cost unknown');
	expect(text).toContain('interventions unknown');
});

test('a repeated implementation counts, but a review and a revised requirement do not', () => {
	const write = {
		actor: 'api',
		unit: 'api.txt',
		revision: 'v1',
		start_ms: 0,
		end_ms: 4,
	};

	expect(
		work_metrics([
			write,
			{ ...write, actor: 'other', review: true },
			{ ...write, revision: 'v2' },
			{ ...write, actor: 'docs', start_ms: 4, end_ms: 6 },
		]),
	).toEqual({ duplicates: 1, overlap: false });
	expect(
		work_metrics([
			write,
			{ ...write, actor: 'docs', end_ms: undefined },
		]).overlap,
	).toBeUndefined();
});

test('cost includes failed work; unknown prices, missing routes and wrong delivery stay visible', async () => {
	const { summaries, runs } = await compare_offline({
		signal,
		attempts: 2,
		open(input) {
			const host = fixture(input);

			return {
				...host,
				check() {
					const { work } = host.check();

					return {
						passed: input.attempt === 1,
						cost_usd:
							input.attempt === 1
								? 2
								: input.pattern === 'flat'
									? undefined
									: 3,
						work:
							input.pattern === 'shared'
								? undefined
								: input.pattern === 'hierarchy'
									? work.map((row) => ({ ...row, actor: 'wrong' }))
									: work,
					};
				},
			};
		},
	});

	expect(
		summaries.find((s) => s.setup === 'split/solo'),
	).toMatchObject({
		pass_rate: 0.5,
		cost_usd: 5,
		cost_per_pass_usd: 5,
	});
	expect(
		summaries.find((s) => s.setup === 'split/flat')
			?.cost_per_pass_usd,
	).toBeUndefined();
	expect(runs.find((r) => r.pattern === 'shared')).toMatchObject({
		passed: false,
		routed: undefined,
	});
	expect(runs.find((r) => r.pattern === 'hierarchy')).toMatchObject({
		passed: false,
		error: 'routing',
	});
});

test('a missing room service cannot pass as direct delegation or lose its cost', async () => {
	const { runs, summaries } = await compare_offline({
		signal,
		open(input) {
			const host = fixture(input);
			host.session.call_tool = async () => {
				throw new Error('Unavailable');
			};

			return {
				...host,
				check: () => ({ ...host.check(), cost_usd: 1 }),
			};
		},
	});

	expect(runs.filter((r) => r.error).map((r) => r.pattern)).toEqual([
		'shared',
		'shared',
	]);
	expect(
		summaries.find((s) => s.setup === 'split/shared'),
	).toMatchObject({
		passed: 0,
		cost_usd: 1,
		cost_per_pass_usd: undefined,
	});
});

test('check failures are labelled; errors and private message text stay out of the report', async () => {
	const { text } = await compare_offline({
		signal,
		open(input) {
			return {
				...fixture(input),
				check() {
					throw new Error('private result');
				},
			};
		},
	});

	expect(text).toContain('split/solo #1: check failed');
	expect(text).not.toContain('private result');
});

test.each([true, false])(
	'teardown failure stops further attempts without masking cancellation (%s)',
	async (cancel) => {
		const controller = new AbortController();

		const close = vi.fn(() => {
			throw new Error('teardown');
		});

		const open = vi.fn((input: Attempt) => {
			if (cancel) controller.abort(new Error('cancelled'));

			return { ...fixture(input), close };
		});

		await expect(
			compare_offline({ signal: controller.signal, open }),
		).rejects.toThrow(
			cancel ? 'cancelled' : 'Offline teardown failed: split/solo #1',
		);
		expect(close).toHaveBeenCalledOnce();
		expect(open).toHaveBeenCalledOnce();
	},
);
