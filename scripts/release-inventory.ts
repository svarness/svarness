import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	copyFileSync,
	globSync,
	mkdirSync,
	mkdtempDisposableSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import * as v from 'valibot';
import { build } from 'vite-plus/pack';
import {
	client_inputs,
	extension_build,
} from '../tools/checks/extension/build.ts';
import { extension_directories } from '../tools/checks/files.ts';

const root = resolve(import.meta.dirname, '..');

function run(cwd: string, command: string, ...args: string[]) {
	return execFileSync(command, args, {
		cwd,
		encoding: 'utf8',
		maxBuffer: 16 * 1024 * 1024,
	}).trim();
}

const revision = run(root, 'git', 'rev-parse', 'HEAD');
const modified = Boolean(run(root, 'git', 'status', '--porcelain'));
const platform = `${process.platform}-${process.arch}`;

const package_fields = v.object({
	name: v.string(),
	version: v.string(),
	license: v.optional(v.string()),
	scripts: v.optional(v.object({ build: v.optional(v.string()) })),
});

function manifest(dir: string) {
	return v.parse(
		package_fields,
		JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')),
	);
}

// vp pack doesn't ship its input graph. Reproduce the build in memory
// and only trust its inputs if every output chunk matches the install.
async function extension_inputs(
	cwd: string,
	installed: string,
	work: string,
) {
	const { client, ...pack } = extension_build(
		manifest(cwd).scripts?.build,
	);

	const dist = join(installed, 'dist');
	const chunks = new Set<string>();

	const inputs = client
		? await client_inputs(cwd, join(dist, 'client'))
		: new Set<string>();

	await build({
		cwd,
		config: false,
		...pack,
		outDir: join(work, 'dry-run'),
		write: false,
		report: false,
		logLevel: 'silent',
		plugins: [
			{
				name: 'verify-packed-inputs',
				generateBundle(_, bundle) {
					for (const chunk of Object.values(bundle)) {
						if (chunk.type !== 'chunk') continue;
						const path = join(dist, chunk.fileName);
						assert(
							readFileSync(path, 'utf8') === chunk.code,
							`Bundle mismatch: ${path}`,
						);
						chunks.add(chunk.fileName);

						for (const id of chunk.moduleIds) inputs.add(id);
					}
				},
			},
		],
	});
	assert(chunks.size > 0);
	assert.deepEqual(
		chunks,
		new Set(
			globSync('**/*.{js,mjs,cjs,d.ts,d.mts,d.cts}', {
				cwd: dist,
				exclude: client ? ['client/**'] : [],
			}),
		),
	);

	return inputs;
}

function property(name: string, value: string) {
	return { name: `svarness:${name}`, value };
}

// npm's SBOM covers installed dependencies but not code bundled into JS.
// Cross-check those two views before adding any bundled-only components.
function check_install(
	clean: string,
	expected: Set<string>,
	tarball: string,
	sha512: string,
) {
	const report = JSON.parse(
		run(
			clean,
			'npm',
			'sbom',
			'--omit=dev',
			'--sbom-format=cyclonedx',
		),
	);

	const actual = new Set<string>();

	for (const item of report.components) {
		actual.add(item.purl);

		if (item.purl === tarball)
			assert.deepEqual(item.hashes, [
				{ alg: 'SHA-512', content: sha512 },
			]);
	}

	assert.deepEqual(actual, new Set([...expected, tarball]));
}

function component(
	dir: string,
	origin: 'tarball' | 'installed' | 'bundled',
) {
	const { name, version, license } = manifest(dir);
	const properties = [property('origin', origin)];

	const notices = readdirSync(dir).filter((file) =>
		/^(licen[sc]e|copying|notice)([.\-_]|$)/i.test(file),
	);

	if (!license || license === 'UNLICENSED')
		properties.push(property('review', 'Check licence'));

	if (!notices.length)
		properties.push(
			property('review', 'No top-level notice or licence file'),
		);

	for (const file of notices)
		properties.push(property('notice', file));

	if (origin !== 'bundled') {
		const binaries = globSync(
			'**/*.{node,so,dll,dylib,wasm,exe,elf}',
			{
				cwd: dir,
				exclude: ['node_modules/**'],
			},
		);

		for (const file of binaries)
			properties.push(property('binary', file));
	}

	return {
		type: 'library',
		name,
		version,
		purl: `pkg:npm/${name.replace('@', '%40')}@${version}`,
		licenses: license ? [{ license: { name: license } }] : [],
		properties,
	};
}

function install(work: string, archive: string) {
	const clean = join(work, 'install');
	mkdirSync(clean);
	// The lockfile must still locate its tarball after downloading the artefact.
	const local = join(work, basename(archive));
	copyFileSync(archive, local);
	writeFileSync(
		join(clean, 'package.json'),
		JSON.stringify({
			name: 'inventory',
			version: '1.0.0',
			private: true,
		}),
	);
	run(
		clean,
		'npm',
		'install',
		'--ignore-scripts',
		'--no-audit',
		'--no-fund',
		'--omit=dev',
		'--package-lock',
		local,
	);

	const replay = archive.slice(0, -4) + '.install';
	mkdirSync(replay);

	for (const file of ['package.json', 'package-lock.json'])
		copyFileSync(join(clean, file), join(replay, file));

	return clean;
}

const from_vite = createRequire(import.meta.resolve('vite'));

function bundled_package(id: string) {
	// Rolldown also emits virtual package IDs like @oxc-project+runtime@VERSION/path.
	const virtual = id.match(/^\0(@[^/+]+\+[^/@]+)@([^/]+)\//);

	if (virtual) {
		const name = virtual[1].replace('+', '/');
		const dir = dirname(from_vite.resolve(name + '/package.json'));
		assert.equal(manifest(dir).version, virtual[2]);

		return dir;
	}

	return id.match(/^(.+\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
}

async function inventory(directory: string, destination: string) {
	using temp = mkdtempDisposableSync(
		join(tmpdir(), 'svarness-sbom-'),
	);

	const cwd = join(root, directory);
	const { name, version } = manifest(cwd);
	const id = `${name.replace('/', '-')}-${version}`;
	const archive = join(destination, `${id}.tgz`);
	const graph = join(temp.path, 'inputs.json');
	const cli = directory === 'apps/terminal';

	if (cli)
		run(cwd, process.execPath, 'build.ts', '--bundle-inputs', graph);
	run(cwd, 'pnpm', 'pack', '--out', archive, '--silent');
	const bytes = readFileSync(archive);
	const hash = createHash('sha512').update(bytes).digest();
	const clean = install(temp.path, archive);
	const installed = join(clean, 'node_modules', name);
	const pkg = component(installed, 'tarball');
	assert.equal(pkg.name, name);
	assert.equal(pkg.version, version);

	// The standalone libraries ship tsc output without bundled dependencies.
	let inputs: Iterable<string> = [];

	if (cli) inputs = JSON.parse(readFileSync(graph, 'utf8'));
	else if (directory.startsWith('extensions/'))
		inputs = await extension_inputs(cwd, installed, temp.path);

	const bundled = new Set<string>();

	for (const id of inputs) {
		const folder = bundled_package(id);

		if (folder) bundled.add(folder);
		else if (id.startsWith('\0'))
			pkg.properties.push(property('generated', id.slice(1)));
		else if (id.includes('/node_modules/'))
			throw new Error('Unresolved bundled package: ' + id);
	}

	const tree = run(
		clean,
		'npm',
		'ls',
		'--omit=dev',
		'--all',
		'--parseable',
	).split('\n');

	assert(tree.includes(installed));
	const components = new Map<string, ReturnType<typeof component>>();

	for (const dir of tree) {
		if (dir === clean || dir === installed) continue;
		const entry = component(dir, 'installed');
		components.set(entry.purl, entry);
	}

	check_install(
		clean,
		new Set(components.keys()),
		pkg.purl,
		hash.toString('hex'),
	);

	for (const dir of bundled) {
		const entry = component(dir, 'bundled');
		const existing = components.get(entry.purl);

		if (!existing) components.set(entry.purl, entry);
		else if (
			!existing.properties.some(
				(p) => p.name === 'svarness:origin' && p.value === 'bundled',
			)
		)
			existing.properties.push(property('origin', 'bundled'));
	}

	const integrity = `sha512-${hash.toString('base64')}`;

	const bom = {
		bomFormat: 'CycloneDX',
		specVersion: '1.5',
		version: 1,
		metadata: {
			component: {
				...pkg,
				type: cli ? 'application' : 'library',
				hashes: [{ alg: 'SHA-512', content: hash.toString('hex') }],
			},
			properties: [
				property('archive', basename(archive)),
				property('integrity', integrity),
				property('revision', revision),
				property('modified', String(modified)),
				property('platform', platform),
				property('node', process.version),
				property('npm', run(clean, 'npm', '--version')),
			],
		},
		components: [...components.values()].sort((a, b) =>
			a.purl.localeCompare(b.purl),
		),
	};

	writeFileSync(
		join(destination, `${id}.cdx.json`),
		JSON.stringify(bom, null, 2) + '\n',
	);
	console.log(`${id}: ${components.size} components on ${platform}`);

	return { name, version, archive: basename(archive), integrity };
}

export async function build_inventories(
	destination: string,
	selected?: ReadonlySet<string>,
) {
	const archives = [];
	mkdirSync(destination);

	for (const directory of [
		'apps/terminal',
		'packages/ai',
		'packages/codemode',
		...extension_directories(root),
	]) {
		const { name, version } = manifest(join(root, directory));

		if (selected && !selected.has(name + '@' + version)) continue;
		archives.push(await inventory(directory, destination));
	}

	return archives;
}

if (import.meta.main) {
	const output = process.argv[2];

	if (!output)
		throw new Error('Pass a new output directory for the inventory.');
	await build_inventories(resolve(output));
}
