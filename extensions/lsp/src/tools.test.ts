import {
	mkdir,
	mkdtempDisposable,
	symlink,
	writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type {
	ExtensionJsonObject,
	ExtensionToolResult,
} from 'svarness';
import { expect, test } from 'vite-plus/test';
import {
	LspClient,
	StartError,
	type LspClientLike,
} from './client.ts';
import { check_files, summarize } from './diagnostics.ts';
import type { Diagnostic } from './protocol.ts';
import { report_changes } from './report.ts';
import { server_for } from './servers.ts';
import { LspSession } from './session.ts';
import { diagnostics_output_schema } from './structured.ts';
import { lsp_tools } from './tools.ts';

const signal = new AbortController().signal;

const helpers = {
	error_text: (error: unknown) =>
		error instanceof Error ? error.message : String(error),
};

const range = {
	start: { line: 2, character: 4 },
	end: { line: 2, character: 6 },
};

type Fake = LspClientLike & {
	started: number;
	stopped: number;
	opened: Map<string, string>;
};

function fake_client(
	diagnostics: (text: string) => Diagnostic[] | null,
	start: () => Promise<void> = async () => {},
): Fake {
	const fake: Fake = {
		started: 0,
		stopped: 0,
		opened: new Map(),
		async start() {
			fake.started++;
			await start();
		},
		async stop() {
			fake.stopped++;
		},
		open: (uri, text) => void fake.opened.set(uri, text),
		hover: async () => ({
			contents: 'T',
		}),
		definition: async () => [{ uri: 'file:///w/a.ts', range }],
		references: async () => [],
		document_symbols: async () => [
			{ name: 'f', kind: 12, range, children: [] },
		],
		diagnostics: async (uri) =>
			diagnostics(fake.opened.get(uri) ?? ''),
	};

	return fake;
}

function by_text(text: string): Diagnostic[] | null {
	if (text.includes('ERROR'))
		return [{ range, severity: 1, message: 'bad', source: 'ts' }];

	return text.includes('SILENT') ? null : [];
}

function session(
	files: Record<string, string>,
	client = fake_client(by_text),
) {
	const created: string[] = [];

	const s = new LspSession({
		helpers,
		cwd: '/w',
		create_client: (options) => {
			created.push(options.command);

			return client;
		},
		read_file: async (path) => {
			const text = files[path];

			if (text === undefined) throw new Error(`no ${path}`);

			return text;
		},
	});

	return { s, client, created };
}

const run = (
	s: LspSession,
	name: string,
	args: ExtensionJsonObject,
) =>
	lsp_tools(s)
		.find((t) => t.name === name)!
		.run(args, new AbortController().signal);

/** The JSON a script receives instead of the text, after a round trip. */
const data_of = (result: ExtensionToolResult) => {
	const { data } = result;

	expect(data).toBeDefined();

	return JSON.parse(JSON.stringify(data)) as Record<string, any>;
};

test('a file with an empty list is clean, with an error is reported', async () => {
	const { s } = session({ '/w/a.ts': 'ok', '/w/b.ts': 'ERROR' });

	const result = await run(s, 'lsp_diagnostics', {
		files: ['a.ts', 'b.ts'],
	});

	expect(result.text).toContain('1 with diagnostics, 1 clean');
	expect(result.text).toContain('/w/a.ts: no diagnostics');
	expect(result.text).toContain('3:5 error [ts]: bad');
});

test('nothing in time is incomplete and never a pass', async () => {
	const { s } = session({ '/w/a.ts': 'SILENT' });

	const { text } = await run(s, 'lsp_diagnostics', {
		files: ['a.ts'],
	});

	expect(text).toContain('1 incomplete (not validated)');
	expect(text).toContain('This is not a clean result');
	expect(text).not.toContain(': no diagnostics');
	expect(text).not.toContain('0 with diagnostics, 1 clean');
});

test('diagnostics offer the server results as data beside the text', async () => {
	const { s } = session({ '/w/a.ts': 'ERROR', '/w/b.ts': 'ok' });

	const result = await run(s, 'lsp_diagnostics', {
		files: ['a.ts', 'b.ts'],
	});

	expect(result.text).toContain('3:5 error [ts]: bad');
	expect(data_of(result)).toEqual({
		files: [
			{
				file: '/w/a.ts',
				status: 'found',
				server: 'typescript',
				wait_ms: 1500,
				diagnostics: [
					{
						severity: 'error',
						message: 'bad',
						source: 'ts',
						line: 3,
						character: 5,
						end_line: 3,
						end_character: 7,
					},
				],
			},
			{
				file: '/w/b.ts',
				status: 'clean',
				server: 'typescript',
				wait_ms: 1500,
				diagnostics: [],
			},
		],
		counts: {
			files: 2,
			found: 1,
			clean: 1,
			failed: 0,
			incomplete: 0,
		},
		complete: true,
	});
});

test('incomplete and unavailable files say so in the data, with the wait and the server', async () => {
	const { s } = session({ '/w/a.ts': 'SILENT' });

	const silent = data_of(
		await run(s, 'lsp_diagnostics', { files: ['a.ts'], wait_ms: 20 }),
	);

	expect(silent.files[0]).toEqual({
		file: '/w/a.ts',
		status: 'incomplete',
		server: 'typescript',
		wait_ms: 20,
		diagnostics: [],
	});
	expect(silent.complete).toBe(false);
	expect(silent.counts.incomplete).toBe(1);

	const { s: missing } = missing_server();

	const failed = data_of(
		await run(missing, 'lsp_diagnostics', { files: ['a.ts'] }),
	);

	expect(failed.files[0]).toMatchObject({
		file: '/w/a.ts',
		status: 'failed',
		server: 'typescript',
		diagnostics: [],
	});
	expect(failed.files[0].unavailable).toContain(
		'was not found on PATH',
	);
	expect(failed.complete).toBe(false);
});

/**
 * Every problem a value has against the part of JSON Schema this tool uses.
 * The host has the real validator and drops data its schema rejects, so the
 * declared schema and the data have to keep matching.
 */
function problems(
	value: unknown,
	schema: Record<string, any>,
	at = 'data',
): string[] {
	const types: string[] = Array.isArray(schema.type)
		? schema.type
		: schema.type
			? [schema.type]
			: [];

	const kind =
		value === null
			? 'null'
			: Array.isArray(value)
				? 'array'
				: typeof value;

	const found: string[] = [];

	if (types.length && !types.includes(kind))
		found.push(`${at}: ${kind} is not ${types.join(' | ')}`);

	if (Array.isArray(schema.enum) && !schema.enum.includes(value))
		found.push(`${at}: ${JSON.stringify(value)} is not listed`);

	if (kind === 'array')
		for (const [i, item] of (value as unknown[]).entries())
			found.push(
				...problems(item, schema.items ?? {}, `${at}[${i}]`),
			);

	if (kind === 'object') {
		const object = value as Record<string, unknown>;
		const properties = schema.properties ?? {};

		for (const key of schema.required ?? [])
			if (!(key in object)) found.push(`${at}: missing ${key}`);

		for (const [key, item] of Object.entries(object)) {
			const described = properties[key];

			found.push(
				...(described
					? problems(item, described, `${at}.${key}`)
					: [`${at}.${key} is not described`]),
			);
		}
	}

	return found;
}

test('the declared output schema describes everything the data holds', async () => {
	const cases = [
		session({ '/w/a.ts': 'ERROR', '/w/b.ts': 'ok' }),
		session({ '/w/a.ts': 'SILENT' }),
		missing_server(),
	];

	for (const { s } of cases) {
		const data = data_of(
			await run(s, 'lsp_diagnostics', { files: ['a.ts', 'b.ts'] }),
		);

		expect(
			problems(
				data,
				diagnostics_output_schema as Record<string, any>,
			),
		).toEqual([]);
	}
});

test('diagnostics are available directly and as structured script results', () => {
	const { s } = session({});
	const tool = lsp_tools(s).find((t) => t.name === 'lsp_diagnostics');

	expect(tool?.codemode).toBe('also');
	expect(tool?.outputSchema).toBe(diagnostics_output_schema);
});

test('navigation tools answer with positions and names', async () => {
	const { s } = session({ '/w/a.ts': 'x' });
	const at = { file: 'a.ts', line: 1, character: 1 };

	expect((await run(s, 'lsp_hover', at)).text).toBe('T');
	expect((await run(s, 'lsp_definition', at)).text).toBe(
		'/w/a.ts:3:5',
	);
	expect((await run(s, 'lsp_references', at)).text).toBe(
		'No references found.',
	);
	expect(
		(await run(s, 'lsp_document_symbols', { file: 'a.ts' })).text,
	).toBe('/w/a.ts: 1 top-level symbol(s)\n  function f @ 3:5');
});

test('a file with no server is an error', async () => {
	const { s, created } = session({});

	expect(
		(
			await run(s, 'lsp_hover', {
				file: 'a.txt',
				line: 1,
				character: 1,
			})
		).text,
	).toContain('No language server is set up');
	expect(created).toEqual([]);
});

test('external files open on request, without automatic checks or external project roots', async () => {
	await using folder = await mkdtempDisposable(
		join(tmpdir(), 'svarness-lsp-'),
	);

	const cwd = join(folder.path, 'workspace');
	const other = join(folder.path, 'other');
	const file = join(other, 'a.ts');
	await mkdir(cwd);
	await mkdir(other);
	await writeFile(join(other, 'package.json'), '{}');
	await writeFile(file, 'ERROR');
	await symlink(other, join(cwd, 'link'), 'dir');

	const client = fake_client(by_text);
	const roots: string[] = [];

	const s = new LspSession({
		helpers,
		cwd,
		create_client: ({ root_uri }) => {
			roots.push(root_uri);

			return client;
		},
	});

	const files = [
		file,
		'../other/a.ts',
		`~/${relative(homedir(), file)}`,
	];

	expect(
		await report_changes(s, [...files, 'link/a.ts'], signal),
	).toBeUndefined();
	expect(roots).toEqual([]);

	const report = await run(s, 'lsp_diagnostics', { files });
	expect(report.text).toContain(
		'Checked 1 file(s): 1 with diagnostics',
	);
	expect(client.opened.get(pathToFileURL(file).href)).toBe('ERROR');
	expect(
		(await run(s, 'lsp_document_symbols', { file: 'link/a.ts' }))
			.text,
	).toContain('function f');
	expect(roots).toEqual([pathToFileURL(cwd).href]);
});

test('a nested project uses hoisted TypeScript 7 for cold references and diagnostics', async () => {
	await using folder = await mkdtempDisposable(
		join(tmpdir(), 'svarness-lsp-'),
	);

	const cwd = folder.path;
	const app = join(cwd, 'app');
	await mkdir(app);
	await mkdir(join(cwd, 'node_modules'));
	await symlink(
		dirname(
			fileURLToPath(import.meta.resolve('typescript/package.json')),
		),
		join(cwd, 'node_modules', 'typescript'),
		'junction',
	);
	await writeFile(join(app, 'tsconfig.json'), '{}');
	await writeFile(join(app, 'a.ts'), 'export const value = 1;');
	await writeFile(
		join(app, 'b.ts'),
		"import { value } from './a'; const x: string = value;",
	);
	const s = new LspSession({ cwd, helpers, trusted: () => true });

	try {
		const refs = await run(s, 'lsp_references', {
			file: 'app/a.ts',
			line: 1,
			character: 14,
		});

		expect(refs.text).toContain('b.ts:1:');

		const checks = await run(s, 'lsp_diagnostics', {
			files: ['app/b.ts'],
		});

		expect(checks.text).toContain('2322');
	} finally {
		await s.stop();
	}
});

test('a local TypeScript 6 project keeps the classic server even under TypeScript 7', async () => {
	await using folder = await mkdtempDisposable(
		join(tmpdir(), 'svarness-lsp-'),
	);

	const cwd = folder.path;
	const app = join(cwd, 'app');

	for (const [dir, version] of [
		[cwd, '7.0.2'],
		[app, '6.0.3'],
	]) {
		const pkg = join(dir, 'node_modules', 'typescript');
		await mkdir(join(pkg, 'bin'), { recursive: true });
		await writeFile(
			join(pkg, 'package.json'),
			JSON.stringify({ version }),
		);
		await writeFile(join(pkg, 'bin', 'tsc'), '');
	}

	const classic = {
		command: 'typescript-language-server',
		args: ['--stdio'],
	};

	expect(server_for('typescript', app, cwd)).toMatchObject(classic);
	expect(server_for('typescript', cwd)).toMatchObject(classic);
});

test('one server per language starts once and stops with the session', async () => {
	const { s, client, created } = session({
		'/w/a.ts': 'a',
		'/w/b.ts': 'b',
		'/w/c.svelte': 'c',
	});

	await run(s, 'lsp_diagnostics', {
		files: ['a.ts', 'b.ts', 'c.svelte'],
	});
	await run(s, 'lsp_document_symbols', { file: 'a.ts' });
	expect(created.sort()).toEqual([
		'svelteserver',
		'typescript-language-server',
	]);
	expect(client.started).toBe(2);
	await s.stop();
	expect(client.stopped).toBe(2);
});

test('concurrent lookups share one replacement after the server exits', async () => {
	let starts = 0;
	let text = 'x';

	const s = new LspSession({
		helpers,
		cwd: '/w',
		read_file: async () => text,
		create_client(options) {
			starts++;

			return new LspClient({
				...options,
				command: process.execPath,
				args: [join(import.meta.dirname, 'fake-server.ts')],
			});
		},
	});

	const lookup = () =>
		run(s, 'lsp_hover', { file: 'a.ts', line: 1, character: 1 });

	try {
		expect((await lookup()).text).toBe('a number');
		text = 'EXIT';
		expect((await lookup()).text).toContain('language server closed');
		text = 'x';
		const results = await Promise.all([lookup(), lookup()]);
		expect(results.map((r) => r.text)).toEqual([
			'a number',
			'a number',
		]);
		expect(starts).toBe(2);
	} finally {
		await s.stop();
	}
});

const missing_server = () =>
	session(
		{},
		fake_client(by_text, async () => {
			throw new StartError('spawn', 'ENOENT');
		}),
	);

test('a missing server is reported once, with how to install it', async () => {
	const { s, created } = missing_server();

	const first = await run(s, 'lsp_document_symbols', {
		file: 'a.ts',
	});

	const second = await run(s, 'lsp_document_symbols', {
		file: 'a.ts',
	});

	expect(first.is_error).toBe(true);
	expect(first.text).toContain(
		'typescript-language-server was not found on PATH',
	);
	expect(first.text).toContain('npm install -g');
	expect(second.text).toContain('reported earlier');
	expect(created).toHaveLength(1);
});

test('the report names changed files that have a server and checks them', async () => {
	const { s } = session({ '/w/a.ts': 'ERROR', '/w/b.ts': 'ok' });

	const report = await report_changes(
		s,
		['a.ts', '/w/b.ts', 'notes.md', 'a.ts'],
		new AbortController().signal,
	);

	expect(report?.sections.details).toContain('/w/a.ts');
	expect(report?.sections.details).not.toContain('notes.md');
});

test('the report keeps nested fences in diagnostics literal', async () => {
	const message = 'before\n````ts\n```\n````\nafter';

	const { s } = session(
		{ '/w/a.ts': 'x' },
		fake_client(() => [{ range, message, severity: 1 }]),
	);

	const report = await report_changes(s, ['a.ts'], signal);

	expect(report?.summary).toBe(
		'Diagnostics: 1 file  1 with diagnostics',
	);
	expect(report?.sections.details).toBe(
		`/w/a.ts: 1 diagnostic(s)\n  3:5 error: ${message}`,
	);
});

test('the report has nothing to say for files without a server', async () => {
	const { s, created } = session({});

	expect(
		await report_changes(
			s,
			['notes.md'],
			new AbortController().signal,
		),
	).toBeUndefined();
	expect(created).toEqual([]);
});

test('the report mentions a missing server once, then stays quiet', async () => {
	const { s } = missing_server();

	const report = await report_changes(s, ['a.ts'], signal);
	expect(report?.summary).toBe('Diagnostics: 1 file  1 failed');
	expect(report?.sections.warnings[0]).toContain(
		'was not found on PATH',
	);
	expect(await report_changes(s, ['a.ts'], signal)).toBeUndefined();
});

const paths = [
	'one.ts',
	'App.svelte',
	'two.ts',
	'/work/three.ts',
	'./one.ts',
];

function offline_session() {
	return new LspSession({
		helpers,
		cwd: '/work',
		read_file: async (path) => path,
		create_client: ({ command }) =>
			fake_client(by_text, async () => {
				if (command !== 'svelteserver') throw new Error('offline');
			}),
	});
}

test('an unavailable server counts each path and has one explanation in both reports', async () => {
	const report = await report_changes(
		offline_session(),
		[...paths, 'notes.md'],
		signal,
	);

	const tool = summarize(await check_files(offline_session(), paths));

	expect(report?.summary).toBe(
		'Diagnostics: 4 files  1 clean  3 failed',
	);
	expect(tool).toContain(
		'Checked 4 file(s): 0 with diagnostics, 1 clean, 3 failed',
	);

	for (const body of [
		[report!.sections.details, ...report!.sections.warnings].join(
			'\n',
		),
		tool,
	]) {
		expect(body.match(/offline/g)).toHaveLength(1);
		expect(body).not.toContain('reported earlier');
		expect(body).toContain(
			'/work/one.ts\n/work/two.ts\n/work/three.ts',
		);
		expect(body).toContain('/work/App.svelte: no diagnostics');
		expect(body).not.toContain('notes.md');
	}
});

test('quiet failures still count alongside ordered results and other unavailable servers', async () => {
	const s = offline_session();
	await report_changes(s, ['one.ts'], signal);
	expect(
		await report_changes(s, ['two.ts', 'three.ts'], signal),
	).toBeUndefined();

	const report = await report_changes(
		s,
		['ERROR.svelte', ...paths, 'x.py', 'SILENT.svelte'],
		signal,
	);

	expect(report?.summary).toBe(
		'Diagnostics: 7 files  1 with diagnostics  1 clean  4 failed  1 incomplete',
	);
	const text = report!.sections.warnings.join('\n');
	expect(report!.sections.details).toMatch(
		/3:5 error \[ts\]: bad[\s\S]+App.svelte: no diagnostics[\s\S]+SILENT.svelte: validation incomplete/,
	);
	expect(text).toContain(
		'typescript language server is unavailable (reported earlier).\n/work/one.ts\n/work/two.ts\n/work/three.ts',
	);
	expect(text).toContain(
		'python language server is unavailable: offline',
	);
	expect(text).toContain('/work/x.py');
});
