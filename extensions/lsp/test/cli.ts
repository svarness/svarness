import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
	copyFileSync,
	mkdirSync,
	mkdtempDisposableSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

function turn(cwd: string, ...args: string[]) {
	writeFileSync(join(cwd, 'a.ts'), 'const x = 1');
	writeFileSync(join(cwd, 'requests'), '');

	const text = execFileSync(
		'svarness',
		[
			'--model',
			'deepseek/deepseek-flash',
			'--approve',
			...args,
			'--print',
			'Inspect and edit a.ts',
		],
		{
			cwd,
			timeout: 15000,
			encoding: 'utf8',
			env: {
				HOME: cwd,
				XDG_CONFIG_HOME: join(cwd, '.config'),
				PATH: `${cwd}:${process.env.PATH}`,
				SVARNESS_DB_PATH: cwd,
				DEEPSEEK_API_KEY: 'offline',
				NODE_OPTIONS: `--import=${import.meta.resolve('./provider.ts')}`,
			},
		},
	);

	const requests = readFileSync(join(cwd, 'requests'), 'utf8')
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line));

	return { text, requests };
}

await test('LSP tools and changed-file diagnostics follow the extension switch', () => {
	const root = resolve(import.meta.dirname, '..');

	const manifest = JSON.parse(
		readFileSync(join(root, 'package.json'), 'utf8'),
	);

	const entry = join(root, manifest.svarness.extensions[0]);
	using tmp = mkdtempDisposableSync(join(tmpdir(), 'svarness-lsp-'));
	const cwd = tmp.path;
	copyFileSync(
		join(import.meta.dirname, '../src/fake-server.ts'),
		join(cwd, 'server.ts'),
	);
	writeFileSync(
		join(cwd, 'typescript-language-server'),
		'#!/bin/sh\necho $$ >> pids\nexec node server.ts\n',
		{ mode: 0o755 },
	);

	const check = () => {
		const { text, requests } = turn(cwd, '-e', entry);
		assert.deepEqual(requests[0].names, [
			'lsp_diagnostics',
			'lsp_hover',
			'lsp_definition',
			'lsp_references',
			'lsp_document_symbols',
		]);
		assert.equal(requests[1].last, 'a number');
		assert.match(text, /Diagnostics: 1 file  1 with diagnostics/);
		assert.match(
			text,
			/a.ts: 1 diagnostic\(s\)\s+1:3 error \[fake\]: bad/,
		);

		const pid = Number(
			readFileSync(join(cwd, 'pids'), 'utf8')
				.trim()
				.split('\n')
				.at(-1),
		);

		assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
	};

	const without = (...args: string[]) => {
		const { text, requests } = turn(cwd, ...args);
		assert.deepEqual(requests[0].names, []);
		assert.equal(readFileSync(join(cwd, 'a.ts'), 'utf8'), 'ERROR');
		assert.doesNotMatch(text, /Diagnostics:/);
	};

	without();
	check();
	const settings_file = join(
		cwd,
		'.config',
		'svarness',
		'settings.json',
	);

	mkdirSync(dirname(settings_file), { recursive: true });
	const key = 'extension:' + entry;
	writeFileSync(settings_file, JSON.stringify({ [key]: 'off' }));
	without('-e', entry);
	writeFileSync(settings_file, '{}');
	check();
});
