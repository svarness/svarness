import { done, writes } from '@svarness/eval/testing';
import {
	lint_clean,
	tests_pass,
	types_check,
	typescript_fixture,
	type Benchmark,
} from '../../../src/benchmark.ts';

export default {
	prompt:
		"Add a triangle shape to shapes.ts: `{ kind: 'triangle', base: number, height: number }`, with area base * height / 2. Add a test for its area to shapes.test.ts.",
	fixture: typescript_fixture,
	checks: [
		tests_pass,
		{
			name: 'triangle area',
			argv: [
				'node',
				'-e',
				"const { area } = await import(process.cwd() + '/shapes.ts'); if (area({ kind: 'triangle', base: 4, height: 3 }) !== 6) process.exit(1)",
			],
		},
		{
			name: 'triangle has a test',
			argv: [
				'node',
				'-e',
				"const t = require('node:fs').readFileSync('shapes.test.ts', 'utf8'); if (!t.includes('triangle')) process.exit(1)",
			],
		},
		types_check,
		lint_clean,
	],
	solution: [
		writes(
			[
				'shapes.ts',
				"export type Shape =\n\t| { kind: 'circle'; radius: number }\n\t| { kind: 'square'; side: number }\n\t| { kind: 'triangle'; base: number; height: number };\n\nfunction assert_never(shape: never): never {\n\tthrow new Error(`Unhandled shape: ${JSON.stringify(shape)}`);\n}\n\nexport function area(shape: Shape): number {\n\tswitch (shape.kind) {\n\t\tcase 'circle':\n\t\t\treturn Math.PI * shape.radius ** 2;\n\t\tcase 'square':\n\t\t\treturn shape.side ** 2;\n\t\tcase 'triangle':\n\t\t\treturn (shape.base * shape.height) / 2;\n\t\tdefault:\n\t\t\treturn assert_never(shape);\n\t}\n}\n\nexport function label(shape: Shape): string {\n\tswitch (shape.kind) {\n\t\tcase 'circle':\n\t\t\treturn `circle r=${shape.radius}`;\n\t\tcase 'square':\n\t\t\treturn `square s=${shape.side}`;\n\t\tcase 'triangle':\n\t\t\treturn `triangle b=${shape.base} h=${shape.height}`;\n\t\tdefault:\n\t\t\treturn assert_never(shape);\n\t}\n}\n",
			],
			[
				'shapes.test.ts',
				"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { area, label } from './shapes.ts';\n\ntest('area of a square', () => {\n\tassert.equal(area({ kind: 'square', side: 3 }), 9);\n});\n\ntest('area of a circle', () => {\n\tassert.ok(Math.abs(area({ kind: 'circle', radius: 1 }) - Math.PI) < 0.005);\n});\n\ntest('area of a triangle', () => {\n\tassert.equal(area({ kind: 'triangle', base: 4, height: 3 }), 6);\n});\n\ntest('labels a circle', () => {\n\tassert.equal(label({ kind: 'circle', radius: 2 }), 'circle r=2');\n});\n",
			],
		),
		done,
	],
} satisfies Benchmark;
