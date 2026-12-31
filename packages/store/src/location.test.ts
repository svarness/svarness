import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { open_databases } from './index.ts';
import {
	absolute_database_path,
	config_file,
	database_files,
	database_location,
	save_database_path,
	settings_file,
	storage_dir,
} from './location.ts';

function folders() {
	const root = mkdtempSync(join(tmpdir(), 'svarness-location-'));
	onTestFinished(() => {
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	});
	vi.stubEnv('HOME', root);
	vi.stubEnv('USERPROFILE', root);
	vi.stubEnv('SVARNESS_DB_PATH', undefined);

	const env = {
		XDG_STATE_HOME: join(root, 'state'),
		XDG_CONFIG_HOME: join(root, 'config'),
	};

	for (const [key, value] of Object.entries(env))
		vi.stubEnv(key, value);

	const config = join(root, 'config', 'svarness', 'config.json');
	expect(homedir()).toBe(root);
	expect(config_file(env)).toBe(config);
	expect(config_file()).toBe(config);

	return { env, root, config };
}

test('without XDG paths the config, settings and storage folder use the temporary home', () => {
	const { root } = folders();
	expect(config_file({})).toBe(
		join(root, '.config', 'svarness', 'config.json'),
	);
	expect(settings_file({})).toBe(
		join(root, '.config', 'svarness', 'settings.json'),
	);
	expect(database_location({}).path).toBe(
		join(root, '.local', 'state', 'svarness'),
	);
});

test('with nothing set the storage location is the svarness state folder', () => {
	const { env, root } = folders();
	expect(database_location(env)).toEqual({
		path: join(root, 'state', 'svarness'),
		source: 'default',
	});
});

test('a saved path wins over the default and says where it came from', () => {
	const { env, root } = folders();
	save_database_path(join(root, 'elsewhere'), env);
	expect(database_location(env)).toEqual({
		path: join(root, 'elsewhere'),
		source: 'saved',
	});
});

test('SVARNESS_DB_PATH wins over a saved path', () => {
	const { env, root } = folders();
	save_database_path(join(root, 'saved'), env);
	const path = join(root, 'env-store');
	expect(
		database_location({ ...env, SVARNESS_DB_PATH: path }),
	).toEqual({
		path,
		source: 'environment',
	});
});

test('database_files resolves history.db and observability.db from directories or legacy .db file paths', () => {
	const { root } = folders();
	const dir = join(root, 'store');
	expect(database_files(dir)).toEqual({
		history: join(dir, 'history.db'),
		observability: join(dir, 'observability.db'),
	});
	expect(storage_dir(join(dir, 'state.db'))).toBe(dir);
	expect(database_files(join(dir, 'state.db'))).toEqual({
		history: join(dir, 'history.db'),
		observability: join(dir, 'observability.db'),
	});
	expect(database_files(':memory:')).toEqual({
		history: ':memory:',
		observability: ':memory:',
	});
});

test('clearing the saved path goes back to the default and keeps other keys', () => {
	const { env, root, config } = folders();
	mkdirSync(dirname(config), { recursive: true });
	writeFileSync(config, '{"other": 1}');
	save_database_path(join(root, 'saved'), env);
	expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({
		other: 1,
		database_path: join(root, 'saved'),
	});

	save_database_path(undefined, env);
	expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({
		other: 1,
	});
	expect(database_location(env).source).toBe('default');
});

test('saving a path makes both new and existing config files private', () => {
	const { env, root, config } = folders();
	save_database_path(join(root, 'saved'), env);
	expect(statSync(config).mode & 0o777).toBe(0o600);
	chmodSync(config, 0o644);
	save_database_path(join(root, 'other'), env);
	expect(statSync(config).mode & 0o777).toBe(0o600);
});

test('a config file that is not a JSON object stops the open instead of guessing', () => {
	const { env, config } = folders();
	mkdirSync(dirname(config), { recursive: true });
	writeFileSync(config, 'not json');
	expect(() => database_location(env)).toThrow(
		'is not a JSON object',
	);
	writeFileSync(config, '{"database_path": 3}');
	expect(() => database_location(env)).toThrow(
		'non-empty database_path',
	);
});

test('a typed path is absolute, with ~/ for the home folder', () => {
	expect(absolute_database_path(' ~/db/store ')).toBe(
		join(homedir(), 'db', 'store'),
	);
	expect(() => absolute_database_path('state.db')).toThrow(
		'absolute path',
	);
});

test('open_databases with no path opens the saved folder and creates nothing at the default', () => {
	const { env, root } = folders();
	const path = join(root, 'saved', 'store');
	save_database_path(path, env);
	expect(database_location().path).toBe(path);
	using dbs = open_databases();
	expect(dbs.history.filename).toBe(join(path, 'history.db'));
	expect(dbs.observability.filename).toBe(
		join(path, 'observability.db'),
	);
	expect(() =>
		statSync(join(root, 'state', 'svarness', 'history.db')),
	).toThrow();
});
