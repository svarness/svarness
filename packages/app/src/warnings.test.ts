import { temp_folder } from '@svarness/domain/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { expect, test } from 'vite-plus/test';
import { route_warnings } from './warnings.ts';

test('warnings go to the log file instead of the default listeners', async () => {
	const dir = temp_folder('svarness-warn-');
	const file = join(dir, 'warnings.log');
	const default_listeners = process.listeners('warning').length;
	const restore = route_warnings(file);

	try {
		expect(process.listeners('warning').length).toBe(1);
		process.emitWarning(
			'too many listeners',
			'MaxListenersExceededWarning',
		);
		await setImmediate();
		expect(readFileSync(file, 'utf8')).toContain(
			'MaxListenersExceededWarning: too many listeners',
		);
	} finally {
		restore();
	}

	expect(process.listeners('warning').length).toBe(default_listeners);
});
