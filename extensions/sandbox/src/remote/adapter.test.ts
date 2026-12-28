import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import { create_offline_test_provider } from '../testing/offline-provider.ts';
import { test_config_dir } from '../testing/secrets.ts';
import { sandbox_adapter } from './adapter.ts';

const signal = new AbortController().signal;

async function fixture() {
	const folder = test_config_dir();

	const guest = await create_offline_test_provider({ folder }).open(
		'guest',
	);

	const place = {
		root: guest.root,
		repo: folder,
		user_folder: 'user',
	};

	return { guest, place };
}

test('a non-streaming command writes in the guest and reports its output once', async () => {
	const { guest, place } = await fixture();

	const adapter = sandbox_adapter(
		{ ...guest, shell: (command) => guest.shell(command) },
		place,
	);

	const on_output = vi.fn();
	await adapter.run('echo hello > note; echo done', {
		signal,
		on_output,
	});
	expect(on_output).toHaveBeenCalledExactlyOnceWith('done\n');
	expect(await adapter.home(signal)).toBe(
		join(place.repo, 'guest/home'),
	);
	const note = join(place.root, 'note');
	expect(
		Buffer.from(await adapter.read(note, signal)).toString(),
	).toBe('hello\n');
	expect(await adapter.list(place.root, signal)).toEqual(['note']);
	await expect(adapter.list(note, signal)).rejects.toMatchObject({
		code: 'ENOTDIR',
	});
	await expect(
		adapter.read(place.root, signal),
	).rejects.toMatchObject({ code: 'EISDIR' });
});

test('edits compare the expected text before replacing or deleting the guest file', async () => {
	const { guest, place } = await fixture();
	const adapter = sandbox_adapter(guest, place);
	const path = join(place.root, 'new dir/a.txt');
	expect(await adapter.resolve(path, signal)).toBe(path);
	await expect(adapter.read(path, signal)).rejects.toMatchObject({
		code: 'ENOENT',
	});
	expect(
		await adapter.write(path, null, Buffer.from('one'), signal),
	).toBe('applied');
	expect(
		await adapter.write(path, 'old', Buffer.from('two'), signal),
	).toBe('stale');
	expect(await adapter.remove(path, 'two', signal)).toBe('stale');
	expect(await adapter.remove(path, 'one', signal)).toBe('applied');
	expect(
		await adapter.list(join(place.root, 'new dir'), signal),
	).toEqual([]);
});
