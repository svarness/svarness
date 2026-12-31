import { temp_folder } from '@svarness/domain/testing';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import { extension_helpers } from './helpers.ts';

test('workspace processes target cwd and can use a private index without changing either repository index', () => {
	const here = realpathSync(temp_folder('process-here-'));
	const other = realpathSync(temp_folder('process-other-'));
	const helpers = extension_helpers();
	const base = helpers.process_env({ base: 'workspace' });

	for (const cwd of [here, other])
		execFileSync('git', ['init', '-q'], { cwd, env: base });

	const git = join(other, '.git');

	try {
		vi.stubEnv('GIT_DIR', git);
		vi.stubEnv('GIT_COMMON_DIR', git);
		vi.stubEnv('GIT_WORK_TREE', other);
		vi.stubEnv('GIT_INDEX_FILE', join(git, 'index'));
		vi.stubEnv('GIT_TERMINAL_PROMPT', '1');
		const inherited = helpers.process_env({ base: 'inherit' });
		const workspace = helpers.process_env({ base: 'workspace' });

		const root = (env: NodeJS.ProcessEnv) =>
			execFileSync('git', ['rev-parse', '--show-toplevel'], {
				cwd: here,
				env,
				encoding: 'utf8',
			}).trim();

		expect(root(inherited)).toBe(other);
		expect(root(workspace)).toBe(here);
		expect(workspace.GIT_TERMINAL_PROMPT).toBe('1');
		const index = join(here, 'private-index');

		const env = helpers.process_env({
			base: 'workspace',
			unset: ['GIT_INDEX_FILE', 'GIT_TERMINAL_PROMPT'],
			set: { GIT_INDEX_FILE: index },
		});

		expect(env.GIT_TERMINAL_PROMPT).toBeUndefined();
		execFileSync('git', ['read-tree', '--empty'], { cwd: here, env });
		expect(existsSync(index)).toBe(true);

		for (const cwd of [here, other])
			expect(existsSync(join(cwd, '.git', 'index'))).toBe(false);
		expect(process.env.GIT_INDEX_FILE).toBe(join(git, 'index'));
	} finally {
		vi.unstubAllEnvs();
	}
});

test('extension git identity supplies usable commit arguments when local settings are empty', async () => {
	const repo = temp_folder('sandbox-author-');

	const git = (...args: string[]) =>
		execFileSync('git', args, { cwd: repo, encoding: 'utf8' });

	git('init', '-q');
	git('config', 'user.name', '');
	git('config', 'user.email', '');
	const author = await extension_helpers().git_identity(repo);
	expect(author.note).toContain(`${author.name} <${author.email}>`);
	expect(git(...author.args, 'config', 'user.name').trim()).toBe(
		author.name,
	);
	expect(git(...author.args, 'config', 'user.email').trim()).toBe(
		author.email,
	);
	expect(git('config', 'user.name').trim()).toBe('');
});

test('an extension can cancel a long request while reading the response', async () => {
	await using server = createServer((_request, reply) => {
		reply.write('waiting');
	}).listen(0, '127.0.0.1');

	await once(server, 'listening');
	const address = server.address();

	if (!(address instanceof Object)) throw new Error('No port');
	const controller = new AbortController();

	const response = await extension_helpers().fetch_no_idle_timeout(
		`http://127.0.0.1:${address.port}/`,
		{ method: 'POST', body: 'run', signal: controller.signal },
	);

	const pending = response.text();
	controller.abort(new Error('command cancelled'));
	await expect(pending).rejects.toBe(controller.signal.reason);
});

test('an extension reads the message and code of a thrown value', () => {
	const helpers = extension_helpers();

	const missing = Object.assign(new Error('gone'), {
		code: 'ENOENT',
	});

	expect([
		helpers.error_text(missing),
		helpers.error_text('plain'),
	]).toEqual(['gone', 'plain']);
	expect([
		helpers.has_code(missing, 'ENOENT'),
		helpers.has_code(missing, 'EPERM'),
		helpers.has_code({ code: 'ENOENT' }, 'ENOENT'),
	]).toEqual([true, false, false]);
});
