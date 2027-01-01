import { afterEach, expect, test } from 'vite-plus/test';
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	AuthFileError,
	default_auth_path,
	secure_auth_file,
	stored_secrets,
} from './auth-file.ts';

const roots: string[] = [];

function root() {
	const dir = mkdtempSync(join(tmpdir(), 'svarness-auth-'));
	roots.push(dir);

	return dir;
}

afterEach(() => {
	for (const dir of roots.splice(0)) rmSync(dir, { recursive: true });
});

const mode = (path: string) => statSync(path).mode & 0o777;

test('the credential file lives under XDG_CONFIG_HOME, else ~/.config', () => {
	expect(default_auth_path({ XDG_CONFIG_HOME: '/x' })).toBe(
		'/x/svarness/auth.json',
	);
	expect(default_auth_path({})).to_end_with(
		'/.config/svarness/auth.json',
	);
});

test('creates a 0700 directory and a 0600 file', () => {
	const path = join(root(), 'nested', 'svarness', 'auth.json');
	secure_auth_file(path);
	expect(mode(join(path, '..'))).toBe(0o700);
	expect(mode(path)).toBe(0o600);
});

test('tightens loose permissions on every start', () => {
	const dir = join(root(), 'svarness');
	mkdirSync(dir, { mode: 0o755 });
	const path = join(dir, 'auth.json');
	writeFileSync(path, '{}', { mode: 0o644 });
	chmodSync(dir, 0o755);
	chmodSync(path, 0o644);
	secure_auth_file(path);
	expect(mode(dir)).toBe(0o700);
	expect(mode(path)).toBe(0o600);
});

test('refuses a symlinked file or directory', () => {
	const base = root();
	const real = join(base, 'elsewhere.json');
	writeFileSync(real, '{}', { mode: 0o600 });
	const dir = join(base, 'svarness');
	mkdirSync(dir, { mode: 0o700 });
	symlinkSync(real, join(dir, 'auth.json'));
	expect(() => secure_auth_file(join(dir, 'auth.json'))).toThrow(
		/symbolic link/,
	);
	symlinkSync(dir, join(base, 'linked'));
	expect(() =>
		secure_auth_file(join(base, 'linked', 'other.json')),
	).toThrow(AuthFileError);
});

test('refuses a file owned by another user', () => {
	const path = join(root(), 'auth.json');
	writeFileSync(path, '{}', { mode: 0o600 });
	const getuid = process.getuid;
	process.getuid = () => statSync(path).uid + 1;

	try {
		expect(() => secure_auth_file(path)).toThrow(/another user/);
	} finally {
		process.getuid = getuid;
	}
});

test('stored_secrets lists stored keys and tokens, never other fields', () => {
	const path = join(root(), 'auth.json');

	writeFileSync(
		path,
		JSON.stringify({
			openai: { type: 'api_key', key: 'stored-api-key-1' },
			anthropic: {
				type: 'oauth',
				access: 'stored-access-1',
				refresh: 'stored-refresh-1',
				expires: 1,
			},
			broken: 'not an object',
		}),
	);

	expect(stored_secrets(path)).toEqual([
		'stored-api-key-1',
		'stored-access-1',
		'stored-refresh-1',
	]);
	expect(stored_secrets(join(root(), 'missing.json'))).toEqual([]);
	writeFileSync(path, '{ not json');
	expect(stored_secrets(path)).toEqual([]);
});
