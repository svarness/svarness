import { expect, test } from 'vite-plus/test';
import { test_secrets } from '../testing/secrets.ts';
import { SandboxKeyStore } from './keys.ts';

test('keys are stored by provider id and read from memory after load', async () => {
	const secrets = test_secrets({ former: 'saved' });
	const store = new SandboxKeyStore(secrets);

	expect(store.keys).toEqual({});
	await store.load(['daytona', 'former']);
	expect(store.keys).toEqual({ former: 'saved' });

	await store.save('daytona', 'dtn_one');
	await store.save('docker-cloud', 'me:dckr_two');
	expect(store.keys).toEqual({
		former: 'saved',
		daytona: 'dtn_one',
		'docker-cloud': 'me:dckr_two',
	});
	expect(secrets.values.get('daytona')).toBe('dtn_one');
});

test('forget removes one key and says whether it was stored', async () => {
	const secrets = test_secrets({
		daytona: 'dtn_one',
		other: 'saved',
	});

	const store = new SandboxKeyStore(secrets);

	await store.load(['daytona', 'other']);
	expect(await store.forget('daytona')).toBe(true);
	expect(await store.forget('daytona')).toBe(false);
	expect(store.keys).toEqual({ other: 'saved' });
	expect([...secrets.values.keys()]).toEqual(['other']);
});

test('a failed save leaves the loaded keys unchanged', async () => {
	const secrets = {
		...test_secrets({ daytona: 'old_key' }),
		set: async () => {
			throw new Error('Interrupted');
		},
	};

	const store = new SandboxKeyStore(secrets);

	await store.load(['daytona']);
	await expect(store.save('daytona', 'new_key')).rejects.toThrow(
		'Interrupted',
	);
	expect(store.keys).toEqual({ daytona: 'old_key' });
});
