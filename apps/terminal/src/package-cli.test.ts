import { temp_folder } from '@svarness/domain/testing';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vite-plus/test';

const name = '@svarness-test/fixture';
const source = `npm:${name}`;
const latest = '1.2.0';

function release(root: string, registry: string, version: string) {
	const manifest = {
		name,
		version,
		type: 'module',
		svarness: { extensions: ['./index.js'] },
		scripts: {
			postinstall: `node -e "require('node:fs').writeFileSync(process.env.HOME + '/script-ran', 'yes')"`,
		},
	};

	writeFileSync(
		join(root, 'package/package.json'),
		JSON.stringify(manifest),
	);

	const bytes = execFileSync('tar', ['-czf', '-', 'package'], {
		cwd: root,
	});

	const path = `/${name}/-/fixture-${version}.tgz`;

	const dist = {
		tarball: registry + path,
		integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
	};

	return { path, bytes, manifest: { ...manifest, dist } };
}

async function registry_fixture(root: string, server: Server) {
	await once(server.listen(0, '127.0.0.1'), 'listening');
	const address = server.address();

	if (!(address instanceof Object))
		throw new Error('No registry port');
	const registry = `http://127.0.0.1:${address.port}`;
	const folder = join(root, 'package');
	mkdirSync(folder);
	writeFileSync(join(folder, 'index.js'), 'export default () => {}');

	const versions: Record<
		string,
		ReturnType<typeof release>['manifest']
	> = {};

	const time: Record<string, string> = {};
	const tarballs = new Map<string, ReturnType<typeof release>>();
	const downloads = new Set<string>();

	function publish(version: string, published: string) {
		const pkg = release(root, registry, version);
		tarballs.set(pkg.path, pkg);
		versions[version] = pkg.manifest;
		time[version] = published;
	}

	server.on('request', (req, res) => {
		const path = decodeURIComponent(req.url ?? '');

		if (path === `/${name}`) {
			res.writeHead(200, {
				'content-type': 'application/json',
				'cache-control': 'no-store',
			});

			return res.end(
				JSON.stringify({
					name,
					'dist-tags': { latest },
					versions,
					time,
				}),
			);
		}

		const pkg = tarballs.get(path);

		if (!pkg) return res.writeHead(404).end();
		downloads.add(pkg.manifest.version);
		res.end(pkg.bytes);
	});

	return { registry, publish, downloads };
}

function package_cli(root: string, registry: string) {
	const env = {
		PATH: process.env.PATH,
		HOME: root,
		INIT_CWD: root,
		XDG_CONFIG_HOME: join(root, 'config'),
		XDG_STATE_HOME: join(root, 'state'),
		NODE_COMPILE_CACHE: join(root, 'compile-cache'),
		npm_config_registry: registry,
		npm_config_cache: join(root, 'npm-cache'),
		npm_config_globalconfig: join(root, 'global.npmrc'),
		npm_config_audit: 'false',
		npm_config_update_notifier: 'false',
		npm_config_fetch_retries: '0',
	};

	return async (...args: string[]) => {
		const { stdout } = await promisify(execFile)(
			process.execPath,
			[
				'--experimental-ffi',
				'--disable-warning=ExperimentalWarning',
				'--import',
				'opentui-svelte/register',
				'src/main.ts',
				...args,
			],
			{ cwd: resolve(import.meta.dirname, '..'), env },
		);

		return stdout;
	};
}

test('package CLI follows the user npm cutoff and allows fresh releases without one', async () => {
	const dir = temp_folder('svarness-npm-');
	await using server = createServer();

	const { registry, publish, downloads } = await registry_fixture(
		dir,
		server,
	);

	const cli = package_cli(dir, registry);
	publish('1.0.0', '2020-01-01T00:00:00.000Z');
	publish('1.1.0', '2021-01-01T00:00:00.000Z');
	publish(latest, new Date().toISOString());

	const config = join(dir, '.npmrc');
	writeFileSync(config, 'before=2020-06-01T00:00:00.000Z\n');
	await cli('install', source);
	expect(await cli('list')).toContain(`${source}@1.0.0`);
	expect([...downloads]).toEqual(['1.0.0']);

	writeFileSync(config, '');
	await cli('update');
	expect(await cli('list')).toContain(`${source}@${latest}`);
	expect([...downloads]).toEqual(['1.0.0', latest]);
	expect(await cli('install', `${source}@${latest}`)).toContain(
		'pinned',
	);
	expect(existsSync(join(dir, 'script-ran'))).toBe(false);

	await cli('remove', source);
	expect(await cli('list')).not.toContain(source);
}, 60_000);
