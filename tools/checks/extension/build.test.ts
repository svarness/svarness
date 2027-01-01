import {
	mkdtempDisposableSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { expect, test } from 'vite-plus/test';
import { client_inputs, extension_build } from './build.ts';

test('the inventory rebuilds all packed extension entries with the original options', () => {
	expect(extension_build('vp pack --no-config src/index.ts')).toEqual(
		{
			entry: ['src/index.ts'],
			client: false,
		},
	);
	expect(
		extension_build(
			'vp pack --no-config --minify --dts src/registration.ts src/client.ts',
		),
	).toEqual({
		entry: ['src/registration.ts', 'src/client.ts'],
		minify: true,
		dts: true,
		client: false,
	});
});

test('a browser build is separate from the packed extension entries', () => {
	const command =
		'vp pack --no-config src/extension.ts && vp build --config client-vite.ts';

	expect(extension_build(command)).toEqual({
		entry: ['src/extension.ts'],
		client: true,
	});
	expect(() =>
		extension_build(command + ' && node extra.js'),
	).toThrow();
	expect(() =>
		extension_build(command.replace('client-vite.ts', 'other.ts')),
	).toThrow();
});

test('the browser inventory checks every asset and returns the bundled modules', async () => {
	using work = mkdtempDisposableSync(join(tmpdir(), 'client-build-'));
	const config_file = join(work.path, 'client-vite.ts');
	writeFileSync(
		config_file,
		`export default { root: import.meta.dirname, build: { assetsDir: '' } };`,
	);
	writeFileSync(
		join(work.path, 'index.html'),
		'<script type="module" src="/main.js"></script>',
	);
	writeFileSync(
		join(work.path, 'main.js'),
		`import './style.css'; console.log('client');`,
	);
	writeFileSync(
		join(work.path, 'style.css'),
		'body { color: green }',
	);
	await build({ configFile: config_file, logLevel: 'silent' });
	const dist = join(work.path, 'dist');
	const inputs = await client_inputs(work.path, dist);
	expect(inputs.has(join(work.path, 'main.js'))).toBe(true);

	for (const name of readdirSync(dist)) {
		const path = join(dist, name);
		const original = readFileSync(path);
		writeFileSync(path, 'changed');
		await expect(client_inputs(work.path, dist)).rejects.toThrow(
			`Bundle mismatch: ${path}`,
		);
		writeFileSync(path, original);
	}

	writeFileSync(join(dist, 'extra.js'), 'extra');
	await expect(client_inputs(work.path, dist)).rejects.toThrow();
});

test('the inventory refuses a build it cannot reproduce', () => {
	expect(() =>
		extension_build('vp pack --no-config --minify'),
	).toThrow();
	expect(() =>
		extension_build('vp pack --no-config --unknown src/index.ts'),
	).toThrow();
	expect(() => extension_build('node build.js')).toThrow();
});
