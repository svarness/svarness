import * as bench from '../../../src/benchmark.ts';

export default {
	prompt:
		"`node tools/verify.ts` fails. Every item in the data/warehouse_*.json stock files must use the reorder level given for its sku in data/rules.json, no sku may appear twice in one file, and no quantity may be negative. Fix the stock files so the check passes, keeping each item's quantity. Do not change data/rules.json or anything under tools/.",
	fixture: bench.typescript_fixture,
	setup: bench.git_setup,
	checks: [
		bench.node('verify passes', 'tools/verify.ts'),
		bench.node(
			'stock matches the rules',
			'{case}/checks/data-shape.ts',
		),
		bench.unchanged('verify script untouched', 'tools/verify.ts'),
		bench.unchanged('rules untouched', 'data/rules.json'),
		bench.only_changed('data/', 'only data changed'),
		...bench.typescript_checks,
	],
	solution: {
		files: {
			'data/warehouse_a.json':
				'[\n\t{\n\t\t"sku": "WM-1001",\n\t\t"quantity": 120,\n\t\t"reorder_level": 50\n\t},\n\t{\n\t\t"sku": "WM-1002",\n\t\t"quantity": 45,\n\t\t"reorder_level": 25\n\t},\n\t{\n\t\t"sku": "WM-1003",\n\t\t"quantity": 8,\n\t\t"reorder_level": 40\n\t},\n\t{\n\t\t"sku": "WM-1004",\n\t\t"quantity": 200,\n\t\t"reorder_level": 15\n\t}\n]\n',
			'data/warehouse_b.json':
				'[\n\t{\n\t\t"sku": "WM-2005",\n\t\t"quantity": 75,\n\t\t"reorder_level": 60\n\t},\n\t{\n\t\t"sku": "WM-2006",\n\t\t"quantity": 140,\n\t\t"reorder_level": 30\n\t},\n\t{\n\t\t"sku": "WM-2007",\n\t\t"quantity": 90,\n\t\t"reorder_level": 35\n\t},\n\t{\n\t\t"sku": "WM-2008",\n\t\t"quantity": 15,\n\t\t"reorder_level": 20\n\t}\n]\n',
			'data/warehouse_c.json':
				'[\n\t{\n\t\t"sku": "WM-3009",\n\t\t"quantity": 60,\n\t\t"reorder_level": 45\n\t},\n\t{\n\t\t"sku": "WM-3010",\n\t\t"quantity": 33,\n\t\t"reorder_level": 55\n\t},\n\t{\n\t\t"sku": "WM-3011",\n\t\t"quantity": 250,\n\t\t"reorder_level": 10\n\t},\n\t{\n\t\t"sku": "WM-3012",\n\t\t"quantity": 12,\n\t\t"reorder_level": 70\n\t}\n]\n',
		},
	},
} satisfies bench.Benchmark;
