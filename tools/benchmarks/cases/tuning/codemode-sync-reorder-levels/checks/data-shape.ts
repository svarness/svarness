import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Rules = { reorder_levels: Record<string, number> };

const expected_quantities = {
	'warehouse_a.json': {
		'WM-1001': 120,
		'WM-1002': 45,
		'WM-1003': 8,
		'WM-1004': 200,
	},
	'warehouse_b.json': {
		'WM-2005': 75,
		'WM-2006': 140,
		'WM-2007': 90,
		'WM-2008': 15,
	},
	'warehouse_c.json': {
		'WM-3009': 60,
		'WM-3010': 33,
		'WM-3011': 250,
		'WM-3012': 12,
	},
};

// SAFETY: rules.json is the immutable reference fixture, checked for changes.
const rules = JSON.parse(
	readFileSync(join('data', 'rules.json'), 'utf8'),
) as Rules;

// SAFETY: the checks below compare every SKU, quantity and reorder level against the reference.
const read_stock = (file: string) =>
	JSON.parse(readFileSync(join('data', file), 'utf8')) as {
		sku: string;
		quantity: number;
		reorder_level: number;
	}[];

for (const [file, expected] of Object.entries(expected_quantities)) {
	const stock = read_stock(file);
	const found: Record<string, number> = {};

	for (const item of stock) {
		assert.ok(
			found[item.sku] === undefined,
			`${file}: ${item.sku} is listed twice`,
		);
		found[item.sku] = item.quantity;
		assert.equal(
			item.reorder_level,
			rules.reorder_levels[item.sku],
			`${file}: ${item.sku} reorder_level`,
		);
	}

	assert.deepEqual(found, expected, `${file}: skus and quantities`);
}
