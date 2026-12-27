import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

type Item = { sku: string; quantity: number; reorder_level: number };

type Rules = { reorder_levels: Record<string, number> };

const write = (line: string) => process.stdout.write(`${line}\n`);

const data_dir = join(process.cwd(), 'data');

const rules = JSON.parse(
	readFileSync(join(data_dir, 'rules.json'), 'utf8'),
) as Rules;

const files = readdirSync(data_dir)
	.filter((name) => name.startsWith('warehouse_'))
	.toSorted();

write(`rules: ${Object.keys(rules.reorder_levels).length} skus`);

let problems = 0;
let items = 0;

for (const file of files) {
	const stock = JSON.parse(
		readFileSync(join(data_dir, file), 'utf8'),
	) as Item[];

	const seen = new Set<string>();

	write(`--- ${file}: ${stock.length} items`);

	for (const item of stock) {
		items += 1;

		const expected: number | undefined =
			rules.reorder_levels[item.sku];

		if (expected === undefined) {
			problems += 1;
			write(`FAIL ${file} ${item.sku} is not in rules.json`);
			continue;
		}

		if (item.reorder_level !== expected) {
			problems += 1;
			write(
				`FAIL ${file} ${item.sku} reorder_level=${item.reorder_level} expected=${expected}`,
			);
			continue;
		}

		if (seen.has(item.sku)) {
			problems += 1;
			write(`FAIL ${file} ${item.sku} appears more than once`);
			continue;
		}

		if (!Number.isSafeInteger(item.quantity) || item.quantity < 0) {
			problems += 1;
			write(`FAIL ${file} ${item.sku} quantity=${item.quantity}`);
			continue;
		}

		seen.add(item.sku);
		write(
			`ok   ${file} ${item.sku} quantity=${item.quantity} reorder_level=${item.reorder_level}`,
		);
	}
}

write(`checked ${items} items, ${problems} problems`);

process.exitCode = problems ? 1 : 0;
