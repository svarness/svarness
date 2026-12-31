import { temp_folder } from '@svarness/domain/testing';
import { spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { transformWithOxc } from 'vite';
import { expect, test } from 'vite-plus/test';
import pkg from '../package.json' with { type: 'json' };

const flags = [
	'--experimental-ffi',
	'--disable-warning=ExperimentalWarning',
	'--conditions=svelte-custom-renderer',
];

const source = new URL('../cli.ts', import.meta.url);

const { code } = await transformWithOxc(
	readFileSync(source, 'utf8'),
	source.pathname,
);

function fixture() {
	const root = temp_folder('svarness-cli-');
	const entry = join(root, pkg.bin.svarness);
	const default_cache = join(root, 'node-compile-cache');
	const custom_cache = join(root, 'custom-cache');
	mkdirSync(dirname(entry), { recursive: true });
	writeFileSync(join(root, 'package.json'), '{"type":"module"}');
	writeFileSync(entry, code);
	writeFileSync(
		join(dirname(entry), 'main.js'),
		`
		import { getCompileCacheDir } from 'node:module';
		import { Worker } from 'node:worker_threads';
		import { once } from 'node:events';
		if (process.argv[2] === '--fail') {
			console.error('main failed');
			process.exit(7);
		}
		const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(\`
			import { getCompileCacheDir } from 'node:module';
			import { parentPort } from 'node:worker_threads';
			parentPort.postMessage(getCompileCacheDir() ?? null);
		\`)));
		const [workerCache] = await once(worker, 'message');
		console.log(JSON.stringify({
			cache: getCompileCacheDir() ?? null,
			envCache: process.env.NODE_COMPILE_CACHE ?? null,
			workerCache,
			flags: process.execArgv,
			args: process.argv.slice(2),
		}));
	`,
	);

	function run(
		env: NodeJS.ProcessEnv = {},
		node_flags: string[] = [],
		args = ['--fixture', 'two words'],
	) {
		return spawnSync(
			process.execPath,
			[...node_flags, entry, ...args],
			{
				cwd: root,
				env: {
					HOME: root,
					USERPROFILE: root,
					TMPDIR: root,
					TEMP: root,
					TMP: root,
					...env,
				},
				encoding: 'utf8',
				timeout: 5_000,
			},
		);
	}

	function start(env?: NodeJS.ProcessEnv, node_flags?: string[]) {
		const child = run(env, node_flags);
		expect(child.error).toBeUndefined();
		expect(child.stderr).toBe('');
		expect(child.status).toBe(0);
		const result = JSON.parse(child.stdout);
		expect(result.flags).toEqual(flags);
		expect(result.args).toEqual(['--fixture', 'two words']);

		return result;
	}

	return { start, run, default_cache, custom_cache };
}

test('the packaged launcher populates and reuses a default cache without propagating it', () => {
	const { start, default_cache } = fixture();
	expect(existsSync(default_cache)).toBe(false);
	const cold = start();
	expect(dirname(cold.cache)).toBe(default_cache);
	expect(cold.envCache).toBeNull();
	expect(cold.workerCache).toBeNull();
	const files = readdirSync(cold.cache).sort();
	expect(files.length).toBeGreaterThan(0);
	expect(start()).toEqual(cold);
	expect(readdirSync(cold.cache).sort()).toEqual(files);
	expect(start({}, flags)).toEqual(cold);
});

test('the packaged launcher respects an existing NODE_COMPILE_CACHE', () => {
	const { start, default_cache, custom_cache } = fixture();
	const result = start({ NODE_COMPILE_CACHE: custom_cache });
	expect(dirname(result.cache)).toBe(custom_cache);
	expect(result.envCache).toBe(custom_cache);
	expect(readdirSync(result.cache).length).toBeGreaterThan(0);
	expect(existsSync(default_cache)).toBe(false);
});

test('NODE_DISABLE_COMPILE_CACHE disables the default and custom cache', () => {
	const { start, default_cache, custom_cache } = fixture();
	const disable = { NODE_DISABLE_COMPILE_CACHE: '1' };
	expect(start(disable).cache).toBeNull();
	expect(
		start({ ...disable, NODE_COMPILE_CACHE: custom_cache }).cache,
	).toBeNull();
	expect(existsSync(default_cache)).toBe(false);
	expect(existsSync(custom_cache)).toBe(false);
});

test('the packaged launcher stays silent if the default cache is unavailable and forwards main failures', () => {
	const { start, run, default_cache } = fixture();
	writeFileSync(default_cache, 'not a directory');
	expect(start().cache).toBeNull();
	const child = run({}, [], ['--fail']);
	expect(child.status).toBe(7);
	expect(child.stdout).toBe('');
	expect(child.stderr.trim()).toBe('main failed');
});
