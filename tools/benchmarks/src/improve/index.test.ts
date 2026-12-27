import type { Results, RunRecord } from '@svarness/eval';
import { expect, test } from 'vite-plus/test';
import { tuning_gate } from './gate.ts';
import {
	improve,
	type ImproveOptions,
	type ImprovePorts,
	type ProposerTurn,
	type Suite,
} from './index.ts';
import { pattern_of } from './text.ts';

const model = 'cheap/model';

const run = (
	name: string,
	passes: readonly boolean[],
	attempt = 1,
): RunRecord => ({
	case: name,
	attempt,
	model,
	session_id: `${name}-${attempt}`,
	checks: passes.map((passed, index) => ({
		name: `check ${index}`,
		passed,
		exit_code: passed ? 0 : 1,
	})),
	passed: passes.every(Boolean),
	rounds: 2,
	input_tokens: 10,
	output_tokens: 5,
	cache_read_tokens: 0,
	cache_write_tokens: 0,
	cost_usd: 0.01,
	duration_ms: 100,
});

const results = (...runs: RunRecord[]): Results => ({
	version: 1,
	started_at: '2026-12-08T00:00:00.000Z',
	attempts: 1,
	models: [model],
	runs,
});

const failing = results(run('a', [true, false]), run('b', [true]));
const fixed = results(run('a', [true, true]), run('b', [true]));
const traded = results(run('a', [true, true]), run('b', [false]));

const options: ImproveOptions = {
	base: 'main',
	model,
	rounds: 3,
	run_id: 'test',
	skill: 'skill text',
	pr: true,
};

function fake_ports(candidates: Results[], changes = true) {
	const log: string[] = [];
	const removed: { dir: string; branch?: string }[] = [];
	const prs: string[] = [];
	let worktrees = 0;
	let round = -1;

	const ports: ImprovePorts = {
		add_worktree: async (branch) => {
			worktrees++;

			if (branch) round++;

			return `/tmp/wt-${worktrees}`;
		},
		remove_worktree: async (dir, branch) => {
			removed.push({ dir, ...(branch && { branch }) });
		},
		shell: async (_dir, argv) => ({
			code: 0,
			output:
				argv[1] === 'status' && changes ? ' M packages/x.ts' : '',
		}),
		run_suite: async (_dir, suite: Suite) => {
			if (suite === 'held-out') return results(run('h', [true]));

			return round < 0 ? failing : (candidates[round] ?? failing);
		},
		evidence: async (failures) =>
			failures
				.map(
					(item) => `${item.case}: ${item.failed_checks.join(', ')}`,
				)
				.join('\n'),
		propose: async (): Promise<ProposerTurn> => ({
			reply: `Pattern: fix round ${round + 1}\n\nDetails.`,
			session_id: `proposer-${round}`,
			cost_usd: 0.02,
			tool_errors: round === 0 ? ['read: Not found: x.ts'] : [],
		}),
		open_pr: async (_dir, branch, _title, body) => {
			prs.push(body);

			return `https://example.invalid/pr/${branch}`;
		},
		log: (line) => log.push(line),
	};

	return { ports, log, removed, prs };
}

test('a change that passes the gate is kept and opened as a pull request', async () => {
	const fake = fake_ports([fixed]);
	const result = await improve(fake.ports, options);

	expect(result.rounds).toHaveLength(1);
	expect(result.rounds[0]!.kept).toBe(true);
	expect(result.kept?.pull_request).toContain('improve/test-1');
	expect(fake.prs[0]).toContain('fix round 1');
	expect(fake.prs[0]).toContain('read: Not found: x.ts');
	expect(fake.removed).toEqual([
		{ dir: '/tmp/wt-1' },
		{ dir: '/tmp/wt-2' },
	]);
});

test('a change that trades one check for another is discarded with its branch', async () => {
	const fake = fake_ports([traded, fixed]);
	const result = await improve(fake.ports, options);

	expect(result.rounds.map((item) => item.kept)).toEqual([
		false,
		true,
	]);
	expect(result.rounds[0]!.steps.at(-1)!.detail).toContain(
		'b/check 0',
	);
	expect(fake.removed).toContainEqual({
		dir: '/tmp/wt-2',
		branch: 'improve/test-1',
	});
});

test('rounds stop at the limit when nothing passes', async () => {
	const fake = fake_ports([]);
	const result = await improve(fake.ports, options);

	expect(result.rounds).toHaveLength(3);
	expect(result.kept).toBeUndefined();
	expect(result.rounds.every((item) => !item.kept)).toBe(true);
});

test('a proposer that changes nothing fails the gate before any eval runs', async () => {
	const fake = fake_ports([fixed], false);
	const result = await improve(fake.ports, { ...options, rounds: 1 });

	expect(result.rounds[0]!.steps).toEqual([
		{
			name: 'a change was made',
			passed: false,
			detail: 'The proposer left no changes.',
		},
	]);
});

test('nothing to improve when every tuning run passes', async () => {
	const fake = fake_ports([]);
	fake.ports.run_suite = async () => fixed;
	const result = await improve(fake.ports, options);

	expect(result.rounds).toEqual([]);
	expect(result.stopped).toContain('harder cases');
});

test('cost counts the cheap model and the proposer only', async () => {
	const fake = fake_ports([fixed]);

	const result = await improve(fake.ports, {
		...options,
		confirm: 'sub/model',
	});

	expect(result.cost_usd).toBeCloseTo(0.08);
});

test('the tuning gate needs more all-pass runs, not just more passing checks', () => {
	const more_checks = results(
		run('a', [true, false]),
		run('b', [true]),
	);

	expect(tuning_gate(failing, more_checks, model).passed).toBe(false);
	expect(tuning_gate(failing, fixed, model).passed).toBe(true);
});

test('the pattern comes from the Pattern line, else the first line', () => {
	expect(pattern_of('Intro\nPattern: deliver the file\nmore')).toBe(
		'deliver the file',
	);
	expect(pattern_of('Fixed the read error message.\n\nMore.')).toBe(
		'Fixed the read error message.',
	);
	expect(pattern_of('')).toBe('Unnamed change');
});
