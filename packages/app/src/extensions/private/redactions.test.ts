import { temp_folder } from '@svarness/domain/testing';
import * as live from '@svarness/model';
import {
	existsSync,
	linkSync,
	mkdirSync,
	readFileSync,
	renameSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { log_redactor } from '../../observe.ts';
import { extension_helpers } from '../helpers.ts';

function redaction_fixture() {
	const root = temp_folder('svarness-mask-');
	const dir = join(root, 'config');
	const path = join(dir, 'accounts.json');
	const registry = join(dir, '.extension-redactions.json');

	const cold = () =>
		log_redactor(live, { auth_path: join(dir, 'auth.json') });

	return {
		dir,
		path,
		registry,
		cold,
		helpers: extension_helpers(dir),
	};
}

const masked = '[REDACTED:Known Secret]';

test('private files publish only field paths before writing; a cold logger reads current values without an extension', () => {
	const { dir, path, registry, helpers, cold } = redaction_fixture();
	const access = ['accounts', '*', 'access'];
	const refresh = ['accounts', '*', 'refresh'];
	const file = helpers.private_file(path, { redact: [access] });
	expect(existsSync(path)).toBe(false);
	expect(statSync(dir).mode & 0o777).toBe(0o700);
	expect(statSync(registry).mode & 0o777).toBe(0o600);
	const token = 'synthetic-access-value';
	const large = 'x'.repeat(100_000);

	const accounts = [
		null,
		{ access: token, refresh: large, expires: 0 },
		{ access: 12 },
	];

	file.write(JSON.stringify({ accounts, label: 'visible-label' }));
	helpers.private_file(path, { redact: [refresh] });
	const inode = statSync(registry).ino;
	helpers.private_file(path, { redact: [refresh, access] });
	expect(statSync(registry).ino).toBe(inode);
	expect(JSON.parse(readFileSync(registry, 'utf8'))).toEqual({
		'accounts.json': [access, refresh],
	});
	const mask = cold();
	expect(mask(`${token} ${large} visible-label`)).toBe(
		`${masked} ${masked} visible-label`,
	);
	const before = mask.snapshot?.();
	const rotated = 'synthetic-rotated-token';
	file.write(
		JSON.stringify({ accounts: { inactive: { access: rotated } } }),
	);
	expect(before?.(token)).toBe(masked);
	expect(mask(`${token} ${rotated}`)).toBe(`${token} ${masked}`);
	file.write('{}');
	expect(cold()(rotated)).toBe(rotated);
});

test('a declaration or damaged metadata cannot replace legacy masks or drop valid siblings', () => {
	const { dir, registry, helpers, cold } = redaction_fixture();
	const path = join(dir, 'mcp-auth.json');
	const file = helpers.private_file(path, { redact: [['other']] });

	const servers = {
		invalid: {
			tokens: { access_token: 'invalid-session', refresh_token: {} },
		},
		expired: {
			tokens: { refresh_token: 'expired-refresh' },
			tokensExpireAt: 0,
		},
	};

	file.write(JSON.stringify({ servers, other: 'another-secret' }));
	writeFileSync(
		join(dir, 'sandboxes.json'),
		JSON.stringify({
			keys: { retired: 'retired-key', malformed: null },
		}),
	);
	const text = 'invalid-session expired-refresh retired-key';
	const expected = `${masked} ${masked} ${masked}`;
	expect(cold()(`${text} another-secret`)).toBe(
		`${expected} ${masked}`,
	);
	const broken = '{"sensitive-fragment":';
	writeFileSync(registry, broken);
	expect(cold()(text)).toBe(expected);
	expect(() =>
		helpers.private_file(path, { redact: [['key']] }),
	).toThrow(/^Invalid private file redactions\.$/);
	expect(readFileSync(registry, 'utf8')).toBe(broken);
});

test('unsafe paths and invalid declarations cannot redirect cold reads or suppress other valid fields', () => {
	const { dir, path, registry, helpers, cold } = redaction_fixture();
	const outside = join(dir, '..', 'other.json');
	const options = { redact: [['key']] };
	writeFileSync(
		outside,
		JSON.stringify({ key: 'outside-credential' }),
	);
	expect(() => helpers.private_file(outside, options)).toThrow();
	expect(existsSync(dir)).toBe(false);
	mkdirSync(dir);
	const linked = join(dir, 'linked.json');
	symlinkSync(outside, linked);
	const second = join(dir, '..', 'second.json');
	writeFileSync(second, readFileSync(outside));
	linkSync(second, join(dir, 'hard.json'));
	expect(() => helpers.private_file(linked, options)).toThrow();
	writeFileSync(
		path,
		JSON.stringify({
			key: 'declared-credential',
			label: 'plain-label',
		}),
	);

	const metadata = {
		'../other.json': options.redact,
		[outside]: options.redact,
		'linked.json': options.redact,
		'hard.json': options.redact,
		'accounts.json': [42, ['key']],
	};

	writeFileSync(registry, JSON.stringify(metadata));
	expect(
		cold()('outside-credential declared-credential plain-label'),
	).toBe(`outside-credential ${masked} plain-label`);
	renameSync(registry, `${registry}.other`);
	symlinkSync(`${registry}.other`, registry);
	expect(cold()('declared-credential')).toBe('declared-credential');
	expect(() => helpers.private_file(path, options)).toThrow();
});
