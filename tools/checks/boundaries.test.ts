import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { inspect_boundaries, type Manifest } from './boundaries.ts';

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

const addon = 'extensions/notes/package.json';
const standalone = JSON.stringify({ name: '@example/notes' });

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
					"import '@vendor/library/subpath';",
					"import 'vite-plus/test';",
				].join('\n'),
				[`${path}/svelte-preload.ts`]: "import 'node:fs';",
			},
			{ [path]: { devDependencies: { 'vite-plus': 'catalog:' } } },
		);

		expect(messages(root).sort()).toEqual([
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
