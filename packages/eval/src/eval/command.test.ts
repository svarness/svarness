import {
	open_observability,
	open_observability_database,
} from '@svarness/store';
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import * as v from 'valibot';
import { expect, test } from 'vite-plus/test';
import { load_cases } from '../cases.ts';
import { bundled_checks_dir, check_tokens } from '../check-tokens.ts';
import { suite_hash } from '../experiment.ts';
import { results_schema } from '../results.ts';
import { done, scripted_source, writes } from '../scripted.ts';
import { eval_workspace, fixture_git as git } from '../test/repo.ts';
import {
	compare_command,
	run_eval,
	type EvalDefaults,
} from './command.ts';

const { scratch, repo } = await eval_workspace();

const defaults = (
	workspace_cases: string,
	extra: Partial<EvalDefaults> = {},
): EvalDefaults => ({
	cases: () => workspace_cases,
	results: (workspace) =>
		join(workspace, '.svarness', 'eval-results'),
	tokens: check_tokens,
	sources: async (names) =>
		names.map((name) =>
			scripted_source(name, [writes(['answer.txt', 'new\n']), done]),
		),
	...extra,
});

test('eval run writes project results without pruning earlier sessions', async () => {
	const root = await repo({ 'answer.txt': 'old\n' });
	const path = join(scratch, 'events.db');
	using db = open_observability_database(path);

	const log_store = open_observability(db, {
		redact: (text) => text,
		days: 365,
		now: () => Date.now() - 30 * 86_400_000,
	});

	log_store.record({ workspace: root, session_id: 'earlier' }, 0, {
		type: 'tool_start',
		call_id: 'read-1',
		name: 'read',
	});
	log_store.end_turn();

	const commit = git(root, 'rev-parse', 'HEAD');
	const cases = await mkdtemp(join(scratch, 'cases-'));
	const dir = join(cases, 'change-answer');
	await mkdir(dir);

	await writeFile(
		join(dir, 'case.json'),
		JSON.stringify({
			prompt: 'Make answer.txt say new.',
			base: { commit },
			checks: [
				{
					name: 'says new',
					argv: [
						process.execPath,
						'{checks}/file-text.js',
						'answer.txt',
						'--has',
						'new',
					],
				},
			],
		}),
	);

	const lines: string[] = [];
	const log = console.log;
	console.log = (line: string) => void lines.push(line);

	try {
		await run_eval(
			['--model', 'script/one', '--attempts', '2', '--db', path],
			root,
			defaults(cases),
			'help',
		);
	} finally {
		console.log = log;
	}

	expect(log_store.trace('earlier').prompts).toHaveLength(1);

	const results_dir = join(root, '.svarness', 'eval-results');
	const [file] = await readdir(results_dir);

	const results = v.parse(
		results_schema,
		JSON.parse(await readFile(join(results_dir, file), 'utf8')),
	);

	expect(results.runs.map((run) => [run.case, run.passed])).toEqual([
		['change-answer', true],
		['change-answer', true],
	]);
	expect(lines.join('\n')).toContain('script/one');
	expect(git(root, 'worktree', 'list').split('\n')).toHaveLength(1);
});

test('eval run sends only the selected skill and fingerprints it without changing the saved case', async () => {
	const skill = '---\ndescription: Fix the answer.\n---\nWrite 42.';

	const root = await repo({
		'.agents/skills/answer/SKILL.md': skill,
		'.agents/skills/private/SKILL.md':
			'---\ndescription: Hidden.\ndisable-model-invocation: true\n---\nPrivate text.',
		'cases/question/fixture/input.txt': 'question',
		'cases/question/case.json': JSON.stringify({
			prompt: 'Solve it.',
			checks: [
				{
					name: 'reply',
					argv: [
						process.execPath,
						'{checks}/file-text.js',
						'--reply',
						'--has',
						'42',
					],
				},
			],
		}),
	});

	const prompts: string[] = [];

	const config = defaults(join(root, 'cases'), {
		sources: async ([name]) => [
			{
				name,
				create: () => ({
					async reply({ messages, on_event }) {
						prompts.push(messages[0].text);
						on_event({ type: 'text', delta: '42' });
					},
				}),
			},
		],
	});

	const run = (...flags: string[]) =>
		run_eval(
			[
				'--model',
				'script/only',
				'--attempts',
				'1',
				'--db',
				'run.db',
				'--out',
				'out.json',
				...flags,
			],
			root,
			config,
			'help',
		);

	await expect(run('--skill', 'private')).rejects.toThrow(
		'No visible skill',
	);
	await run('--skill', 'answer');
	const output = await readFile(join(root, 'out.json'), 'utf8');
	expect(v.parse(results_schema, JSON.parse(output)).skill).toEqual({
		name: 'answer',
		sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
	});
	expect(output).not.toContain('Write 42.');
	await run();
	expect(prompts).toHaveLength(2);
	expect(prompts[0]).toContain(skill);
	expect(prompts[0]).to_end_with('Solve it.');
	expect(prompts[0]).not.toContain('Private text.');
	expect(prompts[1]).toBe('Solve it.');

	const candidate = join(root, 'candidate.json');

	const compare = () =>
		compare_command(['out.json', candidate], root, 'help');

	await writeFile(candidate, output);
	await compare();
	await writeFile(
		candidate,
		output.replace('"question"', '"another"'),
	);
	await expect(compare()).rejects.toThrow(
		'same models, cases, checks and attempts',
	);
});

test('preview is offline; optimization measures each variant and saves only the selected procedure', async () => {
	const root = await repo({
		'cases/task/fixture/answer.txt': 'old',
		'cases/task/case.json': JSON.stringify({
			prompt: 'Update the answer.',
			checks: [
				{
					name: 'correct',
					argv: ['grep', '-q', 'new', 'answer.txt'],
				},
			],
		}),
		'review.json': JSON.stringify({
			name: 'reviewed',
			steps: [
				{ role: 'implement', model: 'script/one', tools: 'edit' },
				{ role: 'review', model: 'script/two', tools: 'edit' },
			],
		}),
	});

	let loads = 0;

	const config = defaults(join(root, 'cases'), {
		sources: async (names) => {
			loads++;

			return names.map((name) =>
				scripted_source(name, [writes(['answer.txt', 'new']), done]),
			);
		},
	});

	const args = [
		'--strategy',
		'review.json',
		'--attempts',
		'1',
		'--optimize',
		'--save-best',
		'shorter',
		'--db',
		'log.db',
	];

	await run_eval([...args, '--preview'], root, config, 'help');
	expect(loads).toBe(0);
	expect(await readdir(root)).not.toContain('.agents');
	await run_eval(args, root, config, 'help');
	const dir = config.results(root);
	const [file] = await readdir(dir);

	const data = v.parse(
		results_schema,
		JSON.parse(await readFile(join(dir, file), 'utf8')),
	);

	expect(
		data.runs.map((r) => [
			r.model,
			r.passed,
			r.steps?.length,
			r.rounds,
		]),
	).toEqual([
		['reviewed', true, 2, 4],
		['reviewed-no-review', true, 1, 2],
	]);

	const saved = await readFile(
		join(root, '.agents/skills/shorter/SKILL.md'),
		'utf8',
	);

	expect(saved).toContain('script/one');
	expect(saved).not.toContain('script/two');
});

test('eval run needs at least one model', async () => {
	await expect(
		run_eval([], scratch, defaults(scratch), 'the help text'),
	).rejects.toThrow('the help text');
});

test('the shared check scripts are found from source and next to a bundle', async () => {
	expect(bundled_checks_dir()).toBe(
		join(import.meta.dirname, '../../checks'),
	);

	const dist = await mkdtemp(join(scratch, 'dist-'));
	expect(bundled_checks_dir(dist)).toBeUndefined();
	await mkdir(join(dist, 'eval-checks'));
	await writeFile(join(dist, 'eval-checks', 'file-text.js'), '');
	expect(bundled_checks_dir(dist)).toBe(join(dist, 'eval-checks'));
});

test('trust is checked before any cases load', async () => {
	const cases = join(scratch, 'no-such-project-cases');

	await expect(
		run_eval(
			[
				'--model',
				'a/b',
				'--workspace',
				scratch,
				'--cases',
				cases,
				'--no-approve',
			],
			scratch,
			defaults(cases, { trust: { setting: 'ask' } }),
			'help',
		),
	).rejects.toThrow(/--approve|not trusted/);
});

test('suite_hash changes when fixture/ or checks/ change, but ignores oracle files', async () => {
	const root = await repo({
		'cases/task/fixture/src/app.ts': 'export const n = 1;\n',
		'cases/task/checks/verify.ts': 'process.exit(0);\n',
		'cases/task/case.json': JSON.stringify({
			prompt: 'Make n equal 2.',
			checks: [
				{ name: 'ok', argv: ['node', '{case}/checks/verify.ts'] },
			],
		}),
	});

	const cases_dir = join(root, 'cases');
	const load_hash = async () =>
		suite_hash(await load_cases(cases_dir));

	const initial = await load_hash();

	await writeFile(
		join(cases_dir, 'task', 'solution.patch'),
		'--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-export const n = 1;\n+export const n = 2;\n',
	);
	await writeFile(
		join(cases_dir, 'task', 'solution.reply.txt'),
		'Done.\n',
	);
	expect(await load_hash()).toBe(initial);

	await writeFile(
		join(cases_dir, 'task', 'fixture', 'src', 'app.ts'),
		'export const n = 10;\n',
	);
	const after_fixture = await load_hash();
	expect(after_fixture).not.toBe(initial);

	await writeFile(
		join(cases_dir, 'task', 'checks', 'verify.ts'),
		'process.exit(1);\n',
	);
	const after_check = await load_hash();
	expect(after_check).not.toBe(after_fixture);
	expect(after_check).not.toBe(initial);
});

test('eval verify rejects when start passes or oracle fails', async () => {
	const root = await repo({
		'cases/already-passing/fixture/a.txt': 'ok\n',
		'cases/already-passing/case.json': JSON.stringify({
			prompt: 'No-op.',
			checks: [{ name: 'present', argv: ['test', '-f', 'a.txt'] }],
		}),
		'cases/bad-oracle/fixture/a.txt': 'old\n',
		'cases/bad-oracle/solution.patch':
			'--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-old\n+still-wrong\n',
		'cases/bad-oracle/case.json': JSON.stringify({
			prompt: 'Change a.txt to new.',
			checks: [
				{ name: 'is new', argv: ['grep', '-q', 'new', 'a.txt'] },
			],
		}),
	});

	const reports: string[] = [];
	const config = defaults(join(root, 'cases'), {
		report: (text) => reports.push(text),
	});

	await expect(
		run_eval(
			['--case', 'already-passing'],
			root,
			config,
			'help',
			'verify',
		),
	).rejects.toThrow('Eval verification failed.');
	expect(reports.at(-1)).toBe(
		'already-passing: all checks already pass',
	);

	await expect(
		run_eval(
			['--case', 'bad-oracle'],
			root,
			config,
			'help',
			'verify',
		),
	).rejects.toThrow('Eval verification failed.');
	expect(reports.at(-1)).toBe('bad-oracle: oracle failed: is new');
});
