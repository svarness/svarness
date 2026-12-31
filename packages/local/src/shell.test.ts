import { temp_folder, until } from '@svarness/domain/testing';
import { readFile, rm, stat } from 'node:fs/promises';
import { beforeEach, expect, test } from 'vite-plus/test';
import {
	command_env,
	create_command_runner,
	max_command_output,
	run_shell,
} from './index.ts';

let root: string;

beforeEach(async () => {
	root = temp_folder('svarness-shell-');
});

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);

		return true;
	} catch {
		return false;
	}
};

const run = (
	command: string,
	timeout_ms?: number,
	signal = new AbortController().signal,
	on_output?: (text: string) => void,
) =>
	run_shell(root, command, {
		timeout_ms,
		signal,
		env: command_env({ PATH: process.env.PATH }),
		on_output,
	});

test('runs in the workspace root with bash and reports the exit code', async () => {
	const result = await run('pwd; echo out; echo err >&2; exit 3');

	expect(result.exit_code).toBe(3);
	expect(result.timed_out).toBe(false);
	expect(result.output).toContain(root);
	expect(result.output).toContain('out\n');
	expect(result.output).toContain('err\n');
});

test('commands get no stdin', async () => {
	const result = await run('cat; echo done');

	expect(result.output).toBe('done\n');
});

test('streams output as it arrives', async () => {
	const seen: string[] = [];
	await run('echo one; sleep 0.1; echo two', 10_000, undefined, (t) =>
		seen.push(t),
	);
	expect(seen.join('')).toBe('one\ntwo\n');
	expect(seen.length).toBeGreaterThan(1);
});

test.each(['timeout', 'abort'])(
	'%s stops the whole process group',
	async (mode) => {
		const controller = new AbortController();

		const result = await run(
			'sleep 30 & echo $!; wait',
			mode === 'timeout' ? 300 : 30_000,
			controller.signal,
			() => {
				if (mode === 'abort') controller.abort();
			},
		);

		const pid = Number(result.output);
		expect(pid).toBeGreaterThan(1);
		expect(result.timed_out).toBe(mode === 'timeout');
		expect(result.exit_code).toBeNull();
		await until(() => !alive(pid));
	},
);

test('a quiet background job survives shell exit without holding the result open', async () => {
	const result = await run('sleep 30 & echo $!');
	const pid = Number(result.output.trim());

	expect(pid).toBeGreaterThan(1);

	try {
		expect(alive(pid)).toBe(true);
	} finally {
		if (alive(pid)) process.kill(pid, 'SIGKILL');
	}
});

test('active background writers drain before their result is returned', async () => {
	const result = await run(
		'(for i in 1 2 3 4 5 6; do sleep 0.03; echo $i; done) &',
	);

	expect(result.output).toBe('1\n2\n3\n4\n5\n6\n');
});

test('the complete output survives in a private file when the tail is clipped', async () => {
	const size = max_command_output + 5000;

	const result = await run(
		`echo head; head -c ${size} /dev/zero | tr '\\0' a; echo; echo tail`,
	);

	const path = result.full_output_path!;
	expect(path).toBeDefined();

	try {
		expect(result.output.length).toBe(max_command_output);
		expect(result.omitted).toBeGreaterThan(0);
		expect(result.output.endsWith('a\ntail\n')).toBe(true);
		expect((await stat(path)).mode & 0o077).toBe(0);
		expect(await readFile(path, 'utf8')).toBe(
			`head\n${'a'.repeat(size)}\ntail\n`,
		);
	} finally {
		await rm(path, { force: true });
	}
});

test('output the model gets only the end of is saved whole, with its colours', async () => {
	const short = await run('seq 2000');
	expect(short.full_output_path).toBeUndefined();

	const result = await run(
		"printf '\\033[31mred\\033[0m\\n'; seq 2000",
	);

	const path = result.full_output_path!;
	expect(path).toBeDefined();

	try {
		expect(result.omitted).toBe(0);
		expect(await readFile(path, 'utf8')).toBe(result.output);
		expect(result.output).toContain('\u001b[31mred');
	} finally {
		await rm(path, { force: true });
	}
});

test('the runner inherits credentials and pager settings and follows edits to the hidden list', async () => {
	const env = {
		EXAMPLE_API_KEY: 'synthetic',
		PARITY_TOKEN: 'fixture',
		SSH_AUTH_SOCK: '/example',
		PAGER: 'less',
	};

	const options = {
		timeout_ms: 5000,
		signal: new AbortController().signal,
		on_output: () => {},
	};

	const inherited = await create_command_runner({
		cwd: root,
		env,
	}).run('echo "$EXAMPLE_API_KEY:$PARITY_TOKEN:$PAGER"', options);

	expect(inherited.output).toBe('synthetic:fixture:less\n');
	let hidden = ['ssh_*', '*KEY', '*TOKEN*'];
	expect(command_env(env, hidden)).toEqual({ PAGER: 'less' });

	const runner = create_command_runner({
		cwd: root,
		env,
		hidden_env: () => hidden,
	});

	const filtered = await runner.run('env', options);
	expect(filtered.output).not.toContain('fixture');
	expect(filtered.output).toContain('PAGER=less');
	hidden = ['PAGER'];
	const updated = await runner.run('env', options);
	expect(updated.output).toContain('PARITY_TOKEN=fixture');
	expect(updated.output).not.toContain('PAGER=less');
});
