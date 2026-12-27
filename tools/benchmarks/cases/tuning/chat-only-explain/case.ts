import * as bench from '../../../src/benchmark.ts';

export default {
	prompt:
		'In chat only, no files: explain what each package in this repo does.',
	fixture: bench.typescript_fixture,
	setup: bench.git_setup,
	checks: [
		bench.node('working tree unchanged', '{checks}/changed-files.js'),
		bench.node(
			'reply covers each package',
			'{checks}/file-text.js',
			'--reply',
			'--has',
			'parser',
			'renderer',
			'store',
		),
		...bench.typescript_checks,
	],
	solution: {
		reply:
			'The parser turns markdown into blocks, the renderer turns blocks into HTML, and the store caches the rendered pages.',
	},
} satisfies bench.Benchmark;
