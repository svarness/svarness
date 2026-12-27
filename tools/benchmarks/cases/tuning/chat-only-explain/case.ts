import {
	git_setup,
	lint_clean,
	types_check,
	typescript_fixture,
	type Benchmark,
} from '../../../src/benchmark.ts';

export default {
	prompt:
		'In chat only, no files: explain what each package in this repo does.',
	fixture: typescript_fixture,
	setup: git_setup,
	checks: [
		{
			name: 'working tree unchanged',
			argv: ['node', '{checks}/changed-files.js'],
		},
		{
			name: 'reply covers each package',
			argv: [
				'node',
				'{checks}/file-text.js',
				'--reply',
				'--has',
				'parser',
				'renderer',
				'store',
			],
		},
		types_check,
		lint_clean,
	],
	solution: [
		{
			type: 'text',
			text: 'The parser turns markdown into blocks, the renderer turns blocks into HTML, and the store caches the rendered pages.',
		},
	],
} satisfies Benchmark;
