import {
	eval_workspace,
	write_files,
} from '@svarness/eval-case/testing';
import { read_bytes } from '@svarness/local';
import { mkdir, mkdtemp, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { eval_reports } from '../reports.ts';
import type { Results, RunRecord } from '../results.ts';
import { project_advice, project_results } from './advice.ts';

const { scratch } = await eval_workspace();
const workspace = () => mkdtemp(join(scratch, 'advice-'));
const cheap = 'p/small';
const large = 'p/large';
const earlier = '2026-01-01T10:00:00.000Z';
const missing = 'Project evals: no matching comparison.';

function trial(
	model: string,
	changes: Partial<RunRecord> = {},
): RunRecord {
	return {
		model,
		case: 'login',
		attempt: 1,
		passed: true,
		checks: [{ name: 'accepts', passed: true, exit_code: 0 }],
		rounds: 1,
		input_tokens: 50,
		output_tokens: 5,
		cache_read_tokens: 0,
		cache_write_tokens: 0,
		cost_usd: model === cheap ? 0.05 : 0.1,
		duration_ms: 1250,
		...changes,
	};
}

function saved(changes: Partial<Results> = {}) {
	const results: Results = {
		version: 1,
		started_at: '2026-01-02T11:30:00.000Z',
		models: [cheap, large],
		attempts: 1,
		runs: [trial(cheap), trial(large)],
		...changes,
	};

	return JSON.stringify(results);
}

test('the dashboard reads single-model reports from both folders and only links retained traces', async () => {
	const root = await workspace();
	const from = Date.parse(earlier);
	const to = Date.parse('2026-01-03T00:00:00.000Z');

	const runs = [
		trial(cheap, { session_id: 'gone' }),
		trial(cheap, {
			attempt: 2,
			session_id: 'live',
			passed: false,
			error: 'failed secret',
			checks: [{ name: 'secret check', passed: false, exit_code: 1 }],
		}),
	];

	await write_files(project_results(root), {
		'single.json': saved({ models: [cheap], attempts: 2, runs }),
		'broken.json': '{',
		'outside.json': saved({ started_at: new Date(to).toISOString() }),
	});
	await write_files(root, {
		'eval-results/old.json': saved({ started_at: earlier }),
	});
	await symlink(
		join(root, 'eval-results', 'old.json'),
		join(project_results(root), 'link.json'),
	);

	const reports = await eval_reports(
		root,
		{ from, to },
		{
			eval_sessions: () => new Set(['live']),
			redact: (text) => text.replaceAll('secret', '***'),
		},
	);

	expect(reports.map((r) => r.started_at)).toEqual([
		Date.parse('2026-01-02T11:30:00Z'),
		from,
	]);
	expect(reports[0].models[0]).toMatchObject({
		passes: 1,
		runs: 2,
		cost_usd: 0.1,
		cost_per_pass_usd: 0.1,
	});
	expect(reports[0].runs.map((r) => r.session_id)).toEqual([
		undefined,
		'live',
	]);
	expect(JSON.stringify(reports)).not.toContain('secret');
});

test('uses only the latest matched comparison, by start time rather than filename', async () => {
	const root = await workspace();

	await write_files(project_results(root), {
		'a.json': saved({
			skill: { name: 'check-fix', sha256: 'a'.repeat(64) },
			thinking: 'high',
		}),
		'z.json': saved({ started_at: earlier }),
		'solo.json': saved({
			started_at: '2026-01-04T10:00:00Z',
			models: [cheap],
			runs: [trial(cheap)],
		}),
	});

	const advice = await project_advice(root);
	expect(advice).toStartWith(
		'Project evals • 2026-01-02 11:30 UTC • a.json',
	);
	expect(advice).toContain('Cases: login');
	expect(advice).toContain('check-fix (aaaaaaaaaaaa)');
	expect(advice).toContain('thinking: high');
	expect(advice).toContain('1/1 passed  │  $0.0500/pass  1.3s/run');
	expect(advice).toContain('every attempt: p/small');
	expect(advice).toContain('Repeat');
});

test('filters before choosing a file and scoring; strategy skills stay with their setup', async () => {
	const root = await workspace();
	const models = [cheap, 'reviewed'];
	const skill = { name: 'debug', sha256: 'f'.repeat(64) };

	const runs = models.flatMap((model) => [
		trial(model, { case: 'other' }),
		trial(model, {
			case: 'search',
			cost_usd: model === cheap ? 0.2 : 0.1,
		}),
	]);

	await write_files(project_results(root), {
		'new.json': saved(),
		'old.json': saved({
			started_at: earlier,
			models,
			runs,
			strategies: [
				{ name: 'reviewed', sha256: 'b'.repeat(64), skill },
			],
		}),
	});

	const advice = await project_advice(root, 'search');
	expect(advice).toContain('old.json');
	expect(advice).toContain('Cases: search');
	expect(advice).not.toContain('other');
	expect(advice).toContain(
		'Strategy reviewed (bbbbbbbbbbbb) • debug (ffffffffffff)',
	);
	expect(advice).toContain('every attempt: reviewed ($0.1000/pass)');
	const missing_case = await project_advice(root, 'absent');
	expect(missing_case).toContain('no matching comparison for absent');
	expect(missing_case).toContain('search');
	expect(missing_case).not.toContain('every attempt:');
	expect(await project_advice(root)).toContain('search');
});

test('rejects missing, duplicate or incompatible trials and impossible outcomes', async () => {
	const root = await workspace();

	const mismatch = (changes: Partial<RunRecord>) =>
		saved({ runs: [trial(cheap), trial(large, changes)] });

	await write_files(project_results(root), {
		'case.json': mismatch({ case: 'other' }),
		'checks.json': mismatch({
			checks: [{ name: 'other', passed: true, exit_code: 0 }],
		}),
		'attempt.json': mismatch({ attempt: 2 }),
		'empty.json': mismatch({ checks: [] }),
		'cost.json': mismatch({ cost_usd: -1 }),
		'failed.json': mismatch({ passed: false }),
		'missing.json': saved({ attempts: 2 }),
		'duplicate.json': saved({
			attempts: 2,
			runs: [
				trial(cheap),
				trial(cheap),
				trial(large),
				trial(large, { attempt: 2 }),
			],
		}),
		'model.json': saved({ models: [cheap, large, 'absent'] }),
	});

	expect(await project_advice(root)).toBe(missing);
});

test('a recent inconclusive result does not revive an older pick', async () => {
	const root = await workspace();

	const checks = [
		{ name: 'one', passed: true, exit_code: 0 },
		{ name: 'two', passed: true, exit_code: 0 },
	];

	const runs = [cheap, large].flatMap((model) => [
		trial(model, { checks }),
		trial(model, {
			checks: checks.toReversed(),
			attempt: 2,
			cost_usd: 0,
		}),
	]);

	await write_files(project_results(root), {
		'old.json': saved({ started_at: earlier }),
		'new.json': saved({ runs, attempts: 2 }),
	});

	const advice = await project_advice(root);
	expect(advice).toContain('new.json');
	expect(advice).toContain('2/2 passed');
	expect(advice).toContain('Cannot rank');
	expect(advice).not.toContain('Repeat');
});

test('ignores malformed, oversized, unrelated and linked results, including linked directories', async () => {
	const root = await workspace();
	const dir = join(root, '.svarness', 'eval-results');
	expect(await project_advice(root)).toBe(missing);

	await write_files(root, { 'elsewhere/data.json': saved() });
	await mkdir(join(root, '.svarness'));
	await symlink(join(root, 'elsewhere'), dir);
	expect(await project_advice(root)).toBe(missing);

	const project = await workspace();
	const results = project_results(project);

	await write_files(results, {
		'big.json': saved() + ' '.repeat(read_bytes),
		'broken.json': '{',
		'other.json': '{}',
		'invalid.json': saved({ started_at: 'unknown' }),
		'not.json.txt': saved(),
		'unsafe.json': saved({ thinking: 'high\nescape' }),
	});

	await symlink(
		join(root, 'elsewhere/data.json'),
		join(results, 'link.json'),
	);
	expect(await project_advice(project)).toBe(missing);
});
