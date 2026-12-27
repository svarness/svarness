import { fileURLToPath } from 'node:url';
import type { TestProjectInlineConfiguration } from 'vitest/config';
import { svelte_tests } from './svelte.ts';

const setup = [fileURLToPath(import.meta.resolve('./matchers.ts'))];

const terminal_flags = [
	'--experimental-ffi',
	'--disable-warning=ExperimentalWarning',
	'--conditions=svelte-custom-renderer',
];

const packages = [
	'packages/app',
	'packages/context',
	'packages/core',
	'packages/directives',
	'packages/eval',
	'packages/eval-case',
	'packages/history',
	'packages/http',
	'packages/local',
	'packages/markdown',
	'packages/model',
	'packages/observability',
	'packages/rules',
	'packages/settings',
	'packages/sqlite',
	'packages/telemetry',
	'packages/presentation',
	'packages/views',
	'apps/reels',
];

const web_project: TestProjectInlineConfiguration = {
	plugins: svelte_tests({ components: 'server' }),
	test: {
		name: 'apps/web',
		root: 'apps/web',
		server: {
			deps: {
				inline: [
					'@lucide/svelte',
					'bits-ui',
					'layerchart',
					'runed',
					'svelte-toolbelt',
				],
			},
		},
		include: ['src/**/*.test.ts'],
		setupFiles: setup,
	},
};

const package_project = (
	dir: string,
): TestProjectInlineConfiguration => ({
	plugins: svelte_tests(),
	test: {
		name: dir,
		root: dir,
		include: ['src/**/*.test.ts'],
		setupFiles: setup,
	},
});

export const projects: TestProjectInlineConfiguration[] = [
	...packages.map(package_project),
	web_project,
	{
		plugins: svelte_tests({ components: 'terminal' }),
		resolve: { conditions: ['svelte-custom-renderer'] },
		ssr: { resolve: { conditions: ['svelte-custom-renderer'] } },
		test: {
			name: 'apps/terminal',
			root: 'apps/terminal',
			include: ['src/**/*.test.ts'],
			setupFiles: [...setup, './src/test/env.ts'],
			server: { deps: { inline: ['opentui-svelte'] } },
			pool: 'forks',
			execArgv: terminal_flags,
		},
	},
	{
		plugins: svelte_tests(),
		test: {
			name: 'tools/benchmarks',
			include: ['tools/benchmarks/src/**/*.test.ts'],
			setupFiles: setup,
		},
	},
	{
		test: {
			name: 'tools/checks',
			root: 'tools/checks',
			include: ['**/*.test.ts'],
			setupFiles: setup,
		},
	},
];
