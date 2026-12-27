import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const module_files = readdirSync('.').filter(
	(name) => name.endsWith('.ts') && !name.endsWith('.test.ts'),
);

assert.ok(module_files.includes('words.ts'), 'words.ts exists');

for (const name of module_files) {
	const source = readFileSync(name, 'utf8');
	const test_name = name.replace('.ts', '.test.ts');

	assert.ok(
		!/export\s+default/.test(source),
		`${name}: no default export`,
	);
	assert.ok(existsSync(test_name), `${name}: ${test_name} exists`);
	assert.ok(
		readFileSync(test_name, 'utf8').includes(
			`./${name.replace('.ts', '')}`,
		),
		`${test_name} test_source ${name}`,
	);

	for (const [, exported] of source.matchAll(
		/export\s+(?:async\s+)?(?:function|const|let|class)\s+(\w+)/g,
	))
		assert.match(
			exported,
			/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/,
			`${name}: ${exported} is snake_case`,
		);
}

const test_source = readFileSync('words.test.ts', 'utf8');

assert.ok(
	test_source.split('test(').length >= 3,
	'words.test.ts has two test_source',
);
