import { mkdtempDisposableSync, realpathSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { onTestFinished } from 'vite-plus/test';

export function temp_folder(prefix = 'svarness-test-') {
	const dir = mkdtempDisposableSync(join(tmpdir(), prefix));
	onTestFinished(() => dir.remove());

	return realpathSync(dir.path);
}

export const tick = () =>
	new Promise((resolve) => setTimeout(resolve, 0));

export async function until(
	ready: () => boolean,
	ms = 10_000,
	{ interval_ms = 10, message = 'Timed out' } = {},
) {
	const end = Date.now() + ms;

	while (!ready()) {
		if (Date.now() > end) throw new Error(message);
		await sleep(interval_ms);
	}
}

export const path_exists = (path: string) =>
	access(path).then(
		() => true,
		() => false,
	);
