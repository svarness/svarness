import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as v from 'valibot';
import { inventory_summary } from './src/lib/server/inventory-report.ts';

const root = resolve(import.meta.dirname, '../..');

const distribution = v.object({
	name: v.string(),
	version: v.string(),
	dist: v.object({ integrity: v.string() }),
});

async function prepare(destination: string, file: string) {
	const text = readFileSync(file, 'utf8');

	const {
		name,
		version,
		archive,
		integrity,
		revision,
		file: output,
	} = inventory_summary(text);

	const spec = `${name}@${version}`;
	const bytes = readFileSync(join(dirname(file), archive));
	const actual = createHash('sha512').update(bytes).digest('base64');
	assert.equal(
		integrity,
		'sha512-' + actual,
		'Report does not match local archive',
	);

	const tag = execFileSync(
		'git',
		['rev-parse', '--verify', `refs/tags/${spec}^{commit}`],
		{ cwd: root, encoding: 'utf8' },
	).trim();

	assert.equal(revision, tag, `Tag mismatch: ${spec}`);

	const response = await fetch(
		`https://registry.npmjs.org/${encodeURIComponent(name)}/${encodeURIComponent(version)}`,
	);

	if (!response.ok)
		throw new Error(`${spec}: npm returned ${response.status}`);
	const pkg = v.parse(distribution, await response.json());
	assert.equal(pkg.name, name);
	assert.equal(pkg.version, version);
	assert.equal(
		pkg.dist.integrity,
		integrity,
		`Published archive differs: ${spec}`,
	);

	writeFileSync(join(destination, output), text, { flag: 'wx' });
	console.log(
		`${spec}: matched npm and ${revision}, prepared ${output}`,
	);
}

const [destination, ...files] = process.argv.slice(2);

if (!destination || !files.length)
	throw new Error(
		'Pass an output directory and generated .cdx.json files.',
	);

for (const file of files) await prepare(destination, file);
