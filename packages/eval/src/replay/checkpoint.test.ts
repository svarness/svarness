import {
	eval_workspace,
	fixture_git,
	write_files,
} from '@svarness/eval-case/testing';
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { load_cases, type EvalCase } from '../cases.ts';
import { default_run_options, run_attempt } from '../run.ts';
import {
	done,
	scripted_source,
	write_call,
	writes,
} from '../scripted.ts';
import { says } from '../test/cases.ts';
import { create_checkpoints } from './checkpoint.ts';

const { scratch } = await eval_workspace();

const failure = {
	role: 'toolResult',
	toolName: 'read',
	isError: true,
};

const success = { ...failure, isError: false };

async function scenario() {
	const root = await mkdtemp(join(scratch, 'capture-'));
	const dir = join(root, 'cases', 'original');
	const workspace = join(root, 'attempt');
	const output = join(root, 'replays');

	const item: EvalCase = {
		name: 'original',
		dir,
		start: { kind: 'fixture', dir: join(dir, 'fixture') },
		prompt: 'Write the answer.',
		setup: [[process.execPath, '-e', 'process.exit(1)']],
		checks: [says('answer', 'answer', 'first')],
	};

	await write_files(dir, { 'fixture/answer': 'before' });
	await write_files(workspace, { answer: 'first' });

	return { item, workspace, output, root };
}

test('replay loads the first failed round per attempt with the original checks and no setup or transcript', async () => {
	const { item, workspace, output } = await scenario();
	const save = create_checkpoints(output, [item]);

	const round = [
		{ role: 'assistant', provider: 'private', content: ['thoughts'] },
		{ ...failure, content: ['tool output'] },
		failure,
		{ ...success, toolName: 'write_file' },
		{ ...failure, toolName: 'run_command', arguments: 'command' },
		{ ...failure, toolName: 'untrusted name' },
	];

	expect(save(item, workspace, [success], 'one')).toBeUndefined();
	expect(await readdir(output)).toEqual([]);

	const first = save(
		{ ...item, prompt: 'Private skill text' },
		workspace,
		round,
		'one',
	);

	await writeFile(join(workspace, 'answer'), 'later');
	expect(save(item, workspace, round, 'one')).toBeUndefined();
	const next = save(item, workspace, [failure], 'two');
	const cases = await load_cases(output);
	expect(cases.map((c) => c.name)).toEqual([first, next]);
	const [replay, later] = cases;
	expect(
		JSON.parse(await readFile(join(replay.dir, 'case.json'), 'utf8')),
	).toEqual({
		prompt: `Continue the task from the current files. Failed tools: read, run_command, unknown.\n\n${item.prompt}`,
		checks: item.checks,
		source_session_id: 'one',
	});
	expect(replay.setup).toEqual([]);
	expect(
		(
			await run_attempt(
				replay,
				1,
				scripted_source('script/bare', [done]),
			)
		).passed,
	).toBe(true);
	expect(
		await readFile(join(later.dir, 'fixture', 'answer'), 'utf8'),
	).toBe('later');
});

test('a scripted attempt snapshots before the next round and keeps accounting even if capture fails', async () => {
	const { item, output } = await scenario();
	item.setup = [];

	const source = scripted_source('script/recover', [
		{
			type: 'calls',
			calls: [
				write_call('progress', 'answer', 'intermediate'),
				{
					type: 'toolCall',
					id: 'failure',
					name: 'read',
					arguments: { path: 'missing' },
				},
			],
		},
		writes(['answer', 'first']),
		done,
	]);

	const notices: string[] = [];

	const options = {
		...default_run_options,
		notice: (text: string) => notices.push(text),
		checkpoint: create_checkpoints(output, [item]),
	};

	const saved = await run_attempt(item, 1, source, options);
	const [replay] = await load_cases(output);

	expect(
		await readFile(join(replay.dir, 'fixture', 'answer'), 'utf8'),
	).toBe('intermediate');
	expect(replay.prompt).toContain('Failed tools: read.');
	expect(
		JSON.parse(await readFile(join(replay.dir, 'case.json'), 'utf8'))
			.source_session_id,
	).toBe(saved.session_id);

	const collision = join(output, 'checkpoint-0002');
	await write_files(collision, { sentinel: 'original' });
	const refused = await run_attempt(item, 2, source, options);
	expect(await readdir(collision)).toEqual(['sentinel']);
	expect(notices).toEqual([
		`Saved checkpoint: ${replay.name}`,
		expect.stringMatching(/^Checkpoint not saved: /),
	]);

	for (const result of [saved, refused]) {
		expect(result.error).toBeUndefined();
		expect(result).toMatchObject({
			passed: true,
			rounds: 3,
			input_tokens: 300,
			cost_usd: 0.03,
		});
	}
});

test('a fixture respects nested Git ignores without using its .git, and excludes dependencies, secrets and symlinks', async () => {
	const { item, workspace, output } = await scenario();
	await write_files(workspace, {
		'.git/config': 'never read',
		'.env.local': 'secret',
		'.svarness/private': 'secret',
		'src/node_modules/pkg/file': 'dependency',
		'src/.gitignore': '*.log\n!keep.log\n',
		'src/debug.log': 'secret',
		'src/keep.log': 'included',
	});
	await symlink(item.dir, join(workspace, 'link'));
	const before = await readdir(workspace, { recursive: true });

	const name = create_checkpoints(output, [item])(
		item,
		workspace,
		[failure],
		'one',
	);

	const captured = await readdir(join(output, name!, 'fixture'), {
		recursive: true,
	});

	expect(captured.sort()).toEqual([
		'answer',
		'src',
		'src/.gitignore',
		'src/keep.log',
	]);
	expect(await readdir(workspace, { recursive: true })).toEqual(
		before,
	);
});

test('a base snapshot includes dirty and new files but not deletions or paths under a replacement symlink', async () => {
	const { item, workspace, output } = await scenario();
	item.start = { kind: 'base', commit: 'HEAD' };
	fixture_git(workspace, 'init', '-q');
	await write_files(workspace, {
		'.gitignore': 'ignored\n',
		deleted: 'gone',
		'nested/answer': 'old',
	});
	fixture_git(workspace, 'add', '-A');
	await rm(join(workspace, 'deleted'));
	await rm(join(workspace, 'nested'), { recursive: true });
	await symlink(join(item.dir, 'fixture'), join(workspace, 'nested'));
	await write_files(workspace, {
		answer: 'updated',
		ignored: 'private',
		fresh: 'new',
	});
	const save = create_checkpoints(output, [item]);

	const target = join(
		output,
		save(item, workspace, [failure], 'base')!,
		'fixture',
	);

	expect((await readdir(target)).sort()).toEqual([
		'.gitignore',
		'answer',
		'fresh',
	]);
	expect(await readFile(join(target, 'answer'), 'utf8')).toBe(
		'updated',
	);
	await mkdir(join(workspace, 'sub'));
	expect(() =>
		save(item, join(workspace, 'sub'), [failure], 'sub'),
	).toThrow('repository root');
	expect(await load_cases(output)).toHaveLength(1);
});

test('refuses unsafe output and unsupported checks before reserving the suite', async () => {
	const { item, root, output } = await scenario();
	const alias = join(root, 'alias');
	await symlink(join(item.dir, 'fixture'), alias);
	expect(() =>
		create_checkpoints(join(alias, 'inside'), [item]),
	).toThrow('outside');

	const checks = [
		{ name: 'uses sibling', argv: ['cmp', '--file={case}/original'] },
	];

	expect(() =>
		create_checkpoints(output, [item, { ...item, checks }]),
	).toThrow('{case}');
	expect(() =>
		create_checkpoints(output, [
			{ ...item, prompt: 'password=private-value' },
		]),
	).toThrow('secret');
	create_checkpoints(output, [item]);
	expect(() => create_checkpoints(output, [item])).toThrow('EEXIST');
});

test('failed captures leave no case and do not retry on a later round', async () => {
	const { item, workspace, output } = await scenario();
	const save = create_checkpoints(output, [item]);

	const capture = (id: string) =>
		save(item, workspace, [failure], id);

	const path = join(workspace, 'z');
	await writeFile(path, 'password=private-value');
	expect(() => capture('one')).toThrow('secret');
	await writeFile(path, 'fixed');
	expect(capture('one')).toBeUndefined();
	await writeFile(path, Buffer.from([0]));
	expect(() => capture('two')).toThrow('UTF-8');
	await writeFile(path, Buffer.alloc(1_048_577));
	expect(() => capture('three')).toThrow('1 MiB');
	expect(await readdir(output)).toEqual([]);
});
