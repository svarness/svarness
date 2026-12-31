import { defineConfig } from 'vite-plus';
import { projects } from './tools/vitest/projects.ts';

const not_owned = [
	'.claude/**',
	'**/.svelte-kit/**',
	'tools/benchmarks/cases/**/fixture/**',
];

export default defineConfig({
	test: { projects },
	fmt: {
		useTabs: true,
		singleQuote: true,
		printWidth: 70,
		trailingComma: 'all',
		proseWrap: 'always',
		svelte: true,
		ignorePatterns: [
			'pnpm-lock.yaml',
			'**/.svelte-kit/**',
			'apps/reels/recordings/*.json',
		],
	},
	lint: {
		ignorePatterns: not_owned,
		options: {
			typeAware: true,
			typeCheck: true,
		},
		rules: {
			'oxc/no-accumulating-spread': 'error',
			'typescript/no-explicit-any': 'error',
			'typescript/no-unnecessary-type-assertion': 'error',
			'max-depth': ['error', { max: 4 }],
			'max-params': ['error', { max: 6 }],
		},
		overrides: [
			{
				// SQLTagStore.run executes a write when used as a template tag.
				files: [
					'extensions/collaboration/src/handoff.ts',
					'extensions/collaboration/src/posts.ts',
					'extensions/collaboration/src/store/index.ts',
					'extensions/collaboration/src/store/listening.ts',
				],
				rules: {
					'no-unused-expressions': [
						'error',
						{ allowTaggedTemplates: true },
					],
				},
			},
		],
	},
});
