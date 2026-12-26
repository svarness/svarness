import ai from '@svarness/ai/package.json' with { type: 'json' };
import { parse_doc } from '@svarness/rules';
import { build_dashboard } from '@svarness/web/build';
import { execFileSync } from 'node:child_process';
import {
	chmod,
	copyFile,
	mkdir,
	readdir,
	readFile,
	rm,
	stat,
	writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	compile_component,
	compile_svelte_module,
	resolve_options,
} from 'opentui-svelte/compile';
import { build, transformWithOxc, type Plugin } from 'vite';
import pkg from './package.json' with { type: 'json' };
import { sql_assets } from './sql-assets.ts';

const here = import.meta.dirname;
const dist = join(here, 'dist');

const runtime_packages = [
	'svelte',
	'@opentui/core',
	'@resvg/resvg-js',
	'@silvia-odwyer/photon-node',
	'quickjs-wasi',
];

// Only the matching adapters import the AI package's optional SDKs.
const external_packages = [
	...runtime_packages,
	...Object.keys(ai.peerDependencies),
];

const missing = runtime_packages.filter(
	(name) => !(name in pkg.dependencies),
);

if (missing.length)
	throw new Error(`Not in dependencies: ${missing.join(', ')}`);

await rm(dist, { recursive: true, force: true });

const sql = sql_assets(join(here, '../..'));

// The release inventory needs inputs from all three bundles, not the
// build tool dependency tree. Keep local paths outside the tarball.
const inputs = new Set<string>();

const report =
	process.argv[2] === '--bundle-inputs' && process.argv[3];

const inventory: Plugin[] = report
	? [
			{
				name: 'bundle-inputs',
				generateBundle(_, bundle) {
					for (const chunk of Object.values(bundle)) {
						if (chunk.type !== 'chunk') continue;

						for (const id of chunk.moduleIds) inputs.add(id);
					}
				},
			},
		]
	: [];

const svelte_options = await resolve_options({
	configFile: join(here, 'svelte.config.ts'),
});

const svelte_terminal: Plugin[] = [
	{
		name: 'svelte-terminal',
		enforce: 'pre',
		async transform(_code, id) {
			const path = id.split('?')[0]!;

			if (!path.endsWith('.svelte')) return;

			return {
				code: compile_component(
					await readFile(path, 'utf8'),
					path,
					svelte_options,
				),
				map: null,
			};
		},
	},
	{
		name: 'svelte-terminal-modules',
		enforce: 'post',
		transform(code, id) {
			const path = id.split('?')[0]!;

			if (!/\.svelte\.[jt]s$/.test(path)) return;

			return {
				code: compile_svelte_module(code, path, svelte_options),
				map: null,
			};
		},
	},
];

const sql_as_text: Plugin = {
	name: 'sql-as-text',
	enforce: 'pre',
	async load(id) {
		const path = id.split('?')[0]!;

		if (!path.endsWith('.sql')) return;

		return `export default ${JSON.stringify(await readFile(path, 'utf8'))};`;
	},
};

const is_external = (id: string) =>
	external_packages.some(
		(name) => id === name || id.startsWith(`${name}/`),
	);

for (const entry of [
	['src/main.ts', 'src/eval.ts'],
	'../../packages/model/src/images/resize-worker.ts',
	'../../packages/codemode/src/worker.ts',
]) {
	await build({
		configFile: false,
		logLevel: 'warn',
		plugins: [
			sql_as_text,
			sql.plugin,
			...svelte_terminal,
			...inventory,
		],
		define: { SVARNESS_PREBUILT: 'true' },
		ssr: {
			noExternal: true,
			external: external_packages,
			target: 'node',
		},
		build: {
			ssr: Array.isArray(entry) ? true : join(here, entry),
			outDir: dist,
			emptyOutDir: false,
			minify: false,
			sourcemap: false,
			rolldownOptions: {
				external: is_external,
				...(Array.isArray(entry) && {
					input: entry.map((path) => join(here, path)),
				}),
				output: {
					entryFileNames: '[name].js',
					chunkFileNames: '[name]-[hash].js',
					codeSplitting: Array.isArray(entry),
				},
			},
		},
	});
}

const web_dist = join(dist, 'web');

await mkdir(web_dist, { recursive: true });

const dashboard = await build_dashboard(inventory);

await writeFile(join(web_dist, 'dashboard.js'), dashboard.js);

await writeFile(join(web_dist, 'app.css'), dashboard.css);

if (report) await writeFile(report, JSON.stringify([...inputs]));

async function emit_script(source: string, out: string) {
	const { code } = await transformWithOxc(
		await readFile(source, 'utf8'),
		source,
	);

	await writeFile(join(out, basename(source, '.ts') + '.js'), code);
}

await emit_script(join(here, 'cli.ts'), dist);

await chmod(join(dist, 'cli.js'), 0o755);

const eval_checks = join(here, '../..', 'packages/eval/checks');
const checks_dist = join(dist, 'eval-checks');

await mkdir(checks_dist, { recursive: true });

for (const file of await readdir(eval_checks))
	await emit_script(join(eval_checks, file), checks_dist);

execFileSync(
	process.execPath,
	[
		fileURLToPath(
			new URL(
				'bin/tsc',
				import.meta.resolve('typescript/package.json'),
			),
		),
		'--ignoreConfig',
		'--declaration',
		'--emitDeclarationOnly',
		'--rewriteRelativeImportExtensions',
		'--skipLibCheck',
		'--target',
		'esnext',
		'--module',
		'nodenext',
		'--outDir',
		dist,
		join(here, '../../packages/domain/src/harness-api/index.ts'),
	],
	{ stdio: 'inherit' },
);

await writeFile(
	join(dist, 'extension.d.ts'),
	"export type * from './harness-api/index.js';\nexport type { Evaluation, SavedCase } from './eval.js';\n",
);

await copyFile(
	join(here, '../../packages/eval/src/library/api.ts'),
	join(dist, 'eval.d.ts'),
);

for (const [name, source] of sql.found) {
	await mkdir(dirname(join(dist, name)), { recursive: true });
	await copyFile(source, join(dist, name));
}

const docs_source = join(here, '../..', 'docs');
const docs = join(dist, 'docs');

await mkdir(docs, { recursive: true });

for (const file of await readdir(docs_source)) {
	if (!file.endsWith('.md')) continue;
	const source = join(docs_source, file);

	if (parse_doc(await readFile(source, 'utf8')).description)
		await copyFile(source, join(docs, file));
}

const raw_base =
	'https://raw.githubusercontent.com/svarness/svarness/main/';

await copyFile(join(here, '../..', 'LICENSE'), join(here, 'LICENSE'));

await copyFile(
	join(here, '../../packages/ai/THIRD_PARTY_NOTICES.txt'),
	join(dist, 'AI_NOTICES.txt'),
);

await writeFile(
	join(here, 'README.md'),
	(
		await readFile(join(here, '../..', 'README.md'), 'utf8')
	).replaceAll('](assets/', `](${raw_base}assets/`),
);

for (const name of ['main.js', 'cli.js'])
	console.log(
		`dist/${name} ${((await stat(join(dist, name))).size / 1024).toFixed(0)} KiB`,
	);
