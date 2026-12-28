import { expect, test, vi } from 'vite-plus/test';
import { offline_test_entry as entry } from '../testing/offline-provider.ts';
import { sandbox_providers } from './index.ts';
import { registered_providers } from './registered.ts';

test('repeated, reserved and malformed providers cannot displace working providers', () => {
	const invalid = [
		null,
		{ ...entry, id: '../bad' },
		{ ...entry, key: { format: 'secret' } },
		{ ...entry, load: false },
		{ ...entry, networks: [] },
		{ ...entry, networks: ['allow'] },
	];

	const reserved = [
		'here',
		'worktree',
		'constructor',
		'daytona',
		'docker-cloud',
		entry.id,
	];

	const notify = vi.fn();

	const providers = registered_providers(
		() => [
			entry,
			...invalid,
			...reserved.map((id) => ({ ...entry, id })),
		],
		sandbox_providers,
		notify,
	);

	expect(providers().map((p) => p.id)).toEqual([entry.id]);
	expect(notify).toHaveBeenCalledTimes(
		invalid.length + reserved.length,
	);

	for (const id of reserved)
		expect(notify).toHaveBeenCalledWith(
			`Sandbox provider id "${id}" is already taken.`,
		);
	expect(notify).toHaveBeenCalledWith(
		'Invalid sandbox provider: key.',
	);
});

test('discovery keeps a bound snapshot until the published entries change', () => {
	const candidate = {
		...entry,
		check_sites() {
			return this.label;
		},
		load: vi.fn(entry.load),
	};

	const values = [candidate];
	const providers = registered_providers(() => values, [], vi.fn());
	expect(providers()[0].check_sites([])).toBe(entry.label);
	candidate.id = 'changed';
	expect(providers()[0].id).toBe(entry.id);
	expect(candidate.load).not.toHaveBeenCalled();
	values.pop();
	expect(providers()).toEqual([]);
});
