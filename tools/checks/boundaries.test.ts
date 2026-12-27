import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { inspect_boundaries, type Manifest } from './boundaries.ts';
import { review } from './review.ts';

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});

function fixture(
	files: Record<string, string> = {},
	overrides: Record<string, Partial<Manifest>> = {},
) {
	const root = mkdtempSync(join(tmpdir(), 'svarness-boundaries-'));
	roots.push(root);

	const manifests = {
		'': { name: 'svarness-monorepo' },
		'packages/domain': { name: '@svarness/domain' },
		'packages/rules': {
			name: '@svarness/rules',
			dependencies: { '@svarness/domain': 'workspace:*' },
		},
		'packages/directives': { name: '@svarness/directives' },
		'packages/markdown': { name: '@svarness/markdown' },
		'packages/core': { name: '@svarness/core' },
		'packages/eval': { name: '@svarness/eval' },
		'packages/presentation': {
			name: '@svarness/presentation',
			dependencies: {
				'@svarness/core': 'workspace:*',
				'@svarness/directives': 'workspace:*',
			},
		},
		'packages/sqlite': { name: '@svarness/sqlite' },
		'apps/web': {
			name: '@svarness/web',
			dependencies: { '@svarness/presentation': 'workspace:*' },
		},
	} satisfies Record<string, Manifest>;

	for (const [path, manifest] of Object.entries(manifests)) {
		const directory = join(root, path);
		mkdirSync(join(directory, 'src'), { recursive: true });
		writeFileSync(
			join(directory, 'package.json'),
			JSON.stringify({
				exports: { '.': './src/index.ts' },
				...manifest,
				...overrides[path],
			}),
		);
		writeFileSync(join(directory, 'src/index.ts'), 'export {};');
	}

	for (const [path, source] of Object.entries(files)) {
		const file = join(root, path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, source);
	}

	return root;
}

const messages = (root: string) =>
	inspect_boundaries(root).issues.map((issue) => issue.message);

test('shows consumers of related modules through aliases and re-exports without requiring a move', () => {
	const root = fixture({
		'packages/core/src/prompt-build.ts':
			'export function build() { return "hello"; }',
		'packages/core/src/prompt-read.ts':
			'export const read = () => "world";',
		'packages/core/src/index.ts':
			"export {build as prompt} from './prompt-build.ts';",
		'packages/core/src/send.ts':
			"import {prompt as make} from './index.ts'; make();",
		'packages/core/src/ui.svelte':
			"<script>\nimport {read} from './prompt-read.ts'; read();\n</script>",
		'packages/core/src/send.test.ts':
			"import {prompt} from './index.ts';",
		'packages/core/src/types.ts':
			"import type {read} from './prompt-read.ts';",
	});

	const { scripts, issues } = inspect_boundaries(root);
	expect(issues).toEqual([]);

	const notes = review(
		scripts,
		new Set(['packages/core/src/prompt-read.ts']),
	).join('\n');

	expect(notes).toContain('packages/core/src/prompt/');
	expect(notes).toContain('send.ts:1 imports build');
	expect(notes).toContain('ui.svelte:2 imports read');
	expect(notes).not.toMatch(/send\.test|types\.ts/);
	expect(
		review(scripts, new Set(['packages/core/src/send.ts'])),
	).toEqual([]);
});

test('resolves a Svelte consumer through a linked workspace package', () => {
	const source = 'packages/core/src/index.ts';

	const root = fixture({
		[source]: 'export const title = "hello";',
		'packages/presentation/src/title.svelte':
			"<script>\nimport {title} from '@svarness/core';\n</script>",
	});

	const scope = join(root, 'node_modules/@svarness');
	mkdirSync(scope, { recursive: true });
	symlinkSync(
		join(root, 'packages/core'),
		join(scope, 'core'),
		'junction',
	);

	const { scripts } = inspect_boundaries(root);
	expect(review(scripts, new Set([source]), true)).toContain(
		'  packages/presentation/src/title.svelte:2 imports title',
	);
});

test('identifies matching bodies across packages, not unrelated declarations with the same name', () => {
	const root = fixture({
		'packages/domain/src/index.ts':
			'export function clean(s) { return s.trim(); }',
		'packages/core/src/index.ts':
			'export const tidy = (s) => { /* same */ return s.trim( ); };',
		'packages/sqlite/src/index.ts':
			'export function clean(s) { return s.toUpperCase(); }',
	});

	const { scripts } = inspect_boundaries(root);

	const notes = review(
		scripts,
		new Set(['packages/core/src/index.ts']),
	).join('\n');

	expect(notes).toContain('domain/src/index.ts:1 clean');
	expect(notes).toContain('core/src/index.ts:1 tidy');
	expect(notes).not.toContain('sqlite');
});

test('shows separate groups of consumers, not exports that are used together', () => {
	const owner = 'packages/core/src/index.ts';

	const sources = {
		[owner]: 'export const a = () => 1; export const b = () => 2;',
		'packages/core/src/one.ts': "import {a} from './index.ts'; a();",
		'packages/core/src/two.ts': "import {b} from './index.ts'; b();",
	};

	const focus = new Set([owner]);

	const separate = review(
		inspect_boundaries(fixture(sources)).scripts,
		focus,
	).join('\n');

	expect(separate).toContain('one.ts:1 imports a');
	expect(separate).toContain('two.ts:1 imports b');

	const together = fixture({
		...sources,
		'packages/core/src/both.ts':
			"import {a,b} from './index.ts'; a(); b();",
	});

	expect(review(inspect_boundaries(together).scripts, focus)).toEqual(
		[],
	);
});

test('reports each copy once without counting overlapping windows', () => {
	const steps = Array.from(
		{ length: 14 },
		(_, i) => 'step(' + i + ');',
	).join(' ');

	const root = fixture({
		'packages/core/src/setup.test.ts': [
			'function a() { ' + steps + ' }',
			'function b() { ' + steps + ' }',
			'function c() { ' + 'run();'.repeat(13) + ' }',
		].join('\n'),
	});

	expect(
		inspect_boundaries(root).issues.map((issue) => issue.line),
	).toEqual([1, 2]);
});

const addon = 'extensions/notes/package.json';
const standalone = JSON.stringify({ name: '@example/notes' });

test('an extension copy points to the public helper bound to that implementation', () => {
	const copy = 'extensions/notes/src/message.ts';

	const root = fixture({
		[addon]: standalone,
		'packages/core/src/index.ts':
			'export const describe = (e) => String(e);',
		'packages/core/src/helpers.ts': [
			"import {describe as format} from './index.ts';",
			"export function helpers(): HarnessApi['helpers'] { return { error_text: format }; }",
		].join('\n'),
		[copy]: 'export const message = (e) => String(e);',
		'extensions/notes/src/other.test.ts':
			'const fixture = (e) => String(e);',
		'extensions/notes/src/index.ts':
			"import { message } from './message.ts'; message('hello');",
	});

	const { scripts, issues } = inspect_boundaries(root);
	expect(issues).toEqual([]);
	const notes = review(scripts, new Set([copy])).join('\n');
	expect(notes).toContain('api.helpers.error_text');
	expect(notes).toContain('packages/core/src/index.ts:1 describe');
	expect(notes).toContain(
		'extensions/notes/src/index.ts:1 imports message',
	);
	expect(notes).not.toContain('other.test.ts');
});

test('workspace extensions can use public types, their own files and npm dependencies', () => {
	const root = fixture({
		[addon]: JSON.stringify({
			name: '@example/notes',
			devDependencies: { svarness: '^1', typescript: '^6' },
			svarness: { extensions: ['./dist/index.js'] },
		}),
		'extensions/notes/src/index.ts':
			"import type { HarnessApi } from 'svarness'; import './format.ts';",
		'apps/terminal/src/extensions/index.ts': "import './user.ts';",
		'.svarness/extensions/local.ts':
			"import '../../packages/app/src/local.ts';",
		'pnpm-workspace.yaml':
			'packages: [apps/*, packages/*, extensions/*]',
	});

	expect(messages(root)).toEqual([]);
});

test.each([
	[
		'extensions/notes/index.mts',
		"import type { T } from '@svarness/domain';",
		'public svarness',
	],
	[
		'extensions/notes/view.svelte',
		`<script>import 'svarness/dist/private.js'</script>`,
		'public svarness',
	],
	[
		'extensions/notes/src/index.cjs',
		"require('../../../packages/app/src/tool')",
		'inside their package',
	],
	[
		'extensions/notes/index.ts',
		"export * from '../other/api.js';",
		'inside their package',
	],
	[
		'extensions/notes/tsconfig.json',
		'{"compilerOptions":{"paths":{"hidden":["../../packages/app/*"]}}}',
		'inside their package',
	],
	[
		'apps/terminal/src/index.ts',
		"import('@example/notes/command')",
		'independent',
	],
	[
		'scripts/bundle.mjs',
		"new URL('../extensions/notes/', import.meta.url)",
		'bundle extension',
	],
	[
		'apps/terminal/build.ts',
		"const root = import.meta.dirname; join(root, '../..', 'extensions', 'notes');",
		'bundle extension',
	],
	[
		'vite.config.ts',
		"import.meta.glob('./extensions/*/src/*.ts')",
		'bundle extension',
	],
])('checks extension boundaries in %s', (file, source, message) => {
	const root = fixture({ [addon]: standalone, [file]: source });
	expect(inspect_boundaries(root).issues).toContainEqual(
		expect.objectContaining({
			file,
			line: 1,
			message: expect.stringContaining(message),
		}),
	);
});

test.each([
	[
		'dependencies',
		{ alias: 'npm:@svarness/core@1' },
		'public svarness',
	],
	[
		'peerDependencies',
		{ '@svarness/domain': '*' },
		'public svarness',
	],
	[
		'devDependencies',
		{ svarness: 'workspace:^' },
		'workspace dependencies',
	],
	[
		'optionalDependencies',
		{ alias: 'file:../../apps/terminal' },
		'inside their package',
	],
])('checks extension %s', (field, dependencies, expected) => {
	const root = fixture({
		[addon]: JSON.stringify({
			name: 'third-party',
			[field]: dependencies,
		}),
	});

	expect(messages(root)).toContainEqual(
		expect.stringContaining(expected),
	);
});

test('the host cannot depend on, alias or bundle an independent package', () => {
	const root = fixture(
		{ [addon]: standalone },
		{
			'': {
				dependencies: { alias: 'npm:@example/notes@^1' },
				devDependencies: { '@example/notes': '1.0.0' },
				bundledDependencies: ['@example/notes'],
				files: ['extensions/notes'],
			},
		},
	);

	expect(
		messages(root).filter((text) => text.includes('independent')),
	).toHaveLength(3);
	expect(messages(root)).toContainEqual(
		expect.stringContaining('bundle extension'),
	);
});

test('accepts the dependency direction of the policy', () => {
	const root = fixture({
		'packages/presentation/src/index.ts': [
			"import type {} from '@svarness/core';",
			"export {} from '@svarness/directives';",
		].join('\n'),
		'apps/web/src/index.ts':
			"import {} from '@svarness/presentation';",
	});

	expect(inspect_boundaries(root).issues).toEqual([]);
});

test('rules can use domain contracts and both layers can use test tools', () => {
	const root = fixture({
		'packages/rules/src/index.ts':
			"import type {} from '@svarness/domain';",
		'packages/domain/src/index.ts': "export * from './limits.ts';",
		'packages/domain/src/limits.test.ts':
			"import { test } from 'vite-plus/test';",
		'packages/rules/src/check.spec.ts':
			"import 'node:assert'; import 'vite-plus/test';",
	});

	expect(inspect_boundaries(root).issues).toEqual([]);
});

test.each([
	['domain', 'rules'],
	['rules', 'core'],
])('%s cannot declare or import %s', (layer, other) => {
	const root = fixture(
		{
			[`packages/${layer}/src/index.ts`]: `export * from '@svarness/${other}';`,
		},
		{
			[`packages/${layer}`]: {
				dependencies: { [`@svarness/${other}`]: 'workspace:*' },
			},
		},
	);

	expect(messages(root)).toEqual([
		`@svarness/${layer} must not depend on @svarness/${other}.`,
		`@svarness/${layer} must not import @svarness/${other}.`,
	]);
});

test.each(['domain', 'rules'])(
	'%s rejects runtime built-ins and external imports even without a runtime dependency declaration',
	(layer) => {
		const path = `packages/${layer}`;

		const root = fixture(
			{
				[`${path}/src/index.ts`]: [
					"import 'path';",
					"import 'bun:sqlite';",
					"import '@vendor/library/subpath';",
					"import 'vite-plus/test';",
				].join('\n'),
				[`${path}/svelte-preload.ts`]: "import 'node:fs';",
			},
			{ [path]: { devDependencies: { 'vite-plus': 'catalog:' } } },
		);

		expect(messages(root).sort()).toEqual([
			expect.stringMatching(/runtime-agnostic.*bun:sqlite/),
			expect.stringMatching(/runtime-agnostic.*node:fs/),
			expect.stringMatching(/runtime-agnostic.*path/),
			`@svarness/${layer} must not use external package @vendor/library in production.`,
			`@svarness/${layer} must not use external package vite-plus in production.`,
		]);
	},
);

test.each(['domain', 'rules'])(
	'%s rejects external runtime dependencies even when unused',
	(layer) => {
		const root = fixture(
			{},
			{
				[`packages/${layer}`]: {
					dependencies: { direct: '*' },
					peerDependencies: { peer: '*' },
					optionalDependencies: { optional: '*' },
					devDependencies: { 'vite-plus': 'catalog:' },
				},
			},
		);

		expect(messages(root).sort()).toEqual(
			['direct', 'optional', 'peer'].map(
				(name) =>
					`@svarness/${layer} must not use external package ${name} in production.`,
			),
		);
	},
);

test('rejects forbidden dependencies even before they are imported', () => {
	const root = fixture(
		{},
		{
			'packages/directives': {
				dependencies: { '@svarness/core': 'workspace:*' },
			},
		},
	);

	expect(messages(root)[0]).toMatch(
		/must not depend on @svarness\/core/,
	);
});

test('a leaf package cannot import a package above it', () => {
	const root = fixture({
		'packages/directives/src/index.ts':
			"import {} from '@svarness/presentation';",
	});

	expect(messages(root)).toContain(
		'@svarness/directives must not import @svarness/presentation.',
	);
});

test('package imports must be declared by the importing package', () => {
	const root = fixture({
		'apps/web/src/index.ts': "import {} from '@svarness/markdown';",
	});

	expect(messages(root)[0]).toMatch(/Declare @svarness\/markdown/);
});

test('rejects private package imports and permits exported subpaths', () => {
	const root = fixture(
		{
			'packages/presentation/src/private.ts':
				"import {} from '@svarness/directives/src/index.ts';",
			'packages/presentation/src/public.ts':
				"import {} from '@svarness/directives/requests';",
		},
		{
			'packages/directives': {
				exports: {
					'.': './src/index.ts',
					'./requests': './src/requests.ts',
				},
			},
		},
	);

	const issues = inspect_boundaries(root).issues;
	expect(issues).toHaveLength(1);
	expect(issues[0]?.message).toMatch(
		/is not a public package export/,
	);
});

test('rejects relative source imports across packages', () => {
	const root = fixture({
		'packages/presentation/src/index.ts':
			"import {} from '../../core/src/index.ts';",
	});

	expect(messages(root)[0]).toMatch(/Cross-package source import/);
});

test('packages cannot import application packages', () => {
	const root = fixture({
		'packages/core/src/index.ts': "import {} from '@svarness/web';",
	});

	expect(messages(root)).toContain(
		'Application packages are not package APIs.',
	);
});

test('an app may be imported only where the policy names it', () => {
	const root = fixture({
		'apps/terminal/src/index.ts': "import {} from '@svarness/web';",
		'apps/extra/src/index.ts': "import {} from '@svarness/web';",
	});

	const dependencies = { '@svarness/web': 'workspace:*' };

	writeFileSync(
		join(root, 'apps/terminal/package.json'),
		JSON.stringify({ name: 'svarness', dependencies }),
	);

	writeFileSync(
		join(root, 'apps/extra/package.json'),
		JSON.stringify({ name: '@svarness/extra', dependencies }),
	);

	const private_imports = inspect_boundaries(root).issues.filter(
		(issue) =>
			issue.message === 'Application packages are not package APIs.',
	);

	expect(private_imports.map((issue) => issue.file)).toEqual([
		'apps/extra/src/index.ts',
	]);
});

test('rejects unknown package names', () => {
	const root = fixture({
		'packages/core/src/index.ts':
			"import {} from '@svarness/missing';",
	});

	expect(messages(root)[0]).toBe(
		'Unknown package @svarness/missing.',
	);
});

test('keeps runtime imports out of runtime-agnostic packages', () => {
	const root = fixture({
		'packages/directives/src/index.ts': "import fs from 'node:fs';",
		'packages/markdown/src/index.ts':
			"import { DatabaseSync } from 'node:sqlite';",
	});

	const found = messages(root).filter((message) =>
		message.includes('runtime-agnostic'),
	);

	expect(found).toHaveLength(2);
});

test('checks Svelte imports, not text that resembles imports', () => {
	const root = fixture({
		'apps/web/src/page.svelte': [
			'<script lang="ts">',
			"import {} from '@svarness/presentation/src/index.ts';",
			'</script>',
			'<p>import anything</p>',
		].join('\n'),
	});

	const issues = inspect_boundaries(root).issues;
	expect(issues).toHaveLength(1);
	expect(issues[0]?.line).toBe(2);
});

test('does not scan dependencies or generated output', () => {
	const root = fixture({
		'packages/core/node_modules/dependency/index.ts':
			"import '@svarness/missing';",
		'apps/web/.svelte-kit/generated.ts':
			"import '@svarness/missing';",
	});

	expect(inspect_boundaries(root).issues).toEqual([]);
});

test('allows test utilities in otherwise runtime-agnostic packages', () => {
	const root = fixture({
		'packages/directives/src/request.test.ts':
			"import { test } from 'node:test';",
		'packages/markdown/src/request.test.ts':
			"import assert from 'node:assert/strict';",
	});

	expect(inspect_boundaries(root).issues).toEqual([]);
});

test('copied test steps match across files, not production code, vendored code or eval fixtures', () => {
	const steps = Array.from(
		{ length: 10 },
		(_, i) => `step(${i});`,
	).join('\n');

	const body = `function setup() {\n${steps}\n}`;
	const first = 'apps/web/src/a.test.ts';
	const second = 'packages/core/src/b.spec.js';

	const root = fixture({
		[first]: body,
		[second]: `test('other', () => {\n// Still a copy\n${steps.replaceAll('step(', 'step /* comment */ ( ')}\n});`,
		'packages/core/src/setup.ts': body,
		'tools/oxlint/anti-slop/rule.test.ts': body,
		'tools/benchmarks/cases/tuning/example/fixture/a.test.ts': body,
	});

	const copies = inspect_boundaries(root).issues;

	expect(copies.map((f) => [f.file, f.line])).toEqual([
		[first, 2],
		[second, 3],
	]);
	expect(copies[0].message).toContain(`${second}:3`);
	expect(copies[1].message).toContain(`${first}:2`);
});

test('allows packages that are not runtime-agnostic to use the runtime', () => {
	const root = fixture({
		'packages/sqlite/src/index.ts': "import fs from 'node:fs';",
	});

	expect(inspect_boundaries(root).issues).toEqual([]);
});

test('reports Svelte parse failures instead of silently skipping a file', () => {
	const root = fixture({
		'apps/web/src/broken.svelte': '<script>import {',
	});

	expect(messages(root)[0]).toMatch(/Could not parse imports/);
});

test('requires every package to have a boundary policy', () => {
	const root = fixture(
		{},
		{ 'packages/sqlite': { name: '@svarness/unlisted' } },
	);

	expect(messages(root)).toContain(
		'@svarness/unlisted has no boundary policy; add it to tools/checks/policy.ts.',
	);
});

test('the dashboard cannot reach past presentation into the database package', () => {
	const root = fixture(
		{ 'apps/web/src/index.ts': "import {} from '@svarness/sqlite';" },
		{
			'apps/web': {
				dependencies: {
					'@svarness/presentation': 'workspace:*',
					'@svarness/sqlite': 'workspace:*',
				},
			},
		},
	);

	expect(messages(root)).toContain(
		'@svarness/web must not depend on @svarness/sqlite.',
	);
	expect(messages(root)).toContain(
		'@svarness/web must not import @svarness/sqlite.',
	);
});

test('keeps pi-ai and its providers inside the model package and the app', () => {
	const root = fixture({
		'packages/core/src/index.ts':
			"import {} from '@earendil-works/pi-ai/providers/openai';",
		'apps/web/src/index.ts':
			"import {} from '@earendil-works/pi-ai';",
	});

	const found = messages(root).filter((message) =>
		message.includes('belongs to @svarness/model, svarness'),
	);

	expect(found).toHaveLength(2);
});
