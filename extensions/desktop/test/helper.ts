#!/usr/bin/env node
// A real stdio peer, with no display or portal access.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import type { ExtensionJsonObject } from 'svarness';

const log = (line: string) =>
	appendFileSync(join(import.meta.dirname, 'requests'), line + '\n');

const consent = process.env.FAKE_DESKTOP_CONSENT;

log(JSON.stringify(process.argv.slice(2)));

for await (const line of createInterface({ input: process.stdin })) {
	log(line);
	const { id, op, monitor, path, text } = JSON.parse(line);

	const reply = (body: ExtensionJsonObject) =>
		console.log(JSON.stringify({ id, ...body }));

	if (consent === 'deny') {
		console.error('Portal access denied');
		process.exit(1);
	}

	if (consent === 'wait' || text === 'block') continue;

	if (text === 'hold') {
		while (!existsSync(join(import.meta.dirname, 'resume')))
			await wait(5);
	}

	if (text === 'exit') process.exit(1);

	if (text === 'wrong-id') reply({ id: id + 1, result: {} });
	else if (text === 'malformed') console.log('not JSON');
	else if (monitor === 9)
		reply({ error: 'monitor 9 not in this session' });
	else if (op === 'monitors')
		reply({ result: [{ index: 0, pixels: [1, 1] }] });
	else if (op === 'screenshot') {
		if (dirname(dirname(path)) !== import.meta.dirname)
			throw new Error('Not a temporary screenshot');
		const png = Buffer.from(process.env.FAKE_DESKTOP_PNG!, 'base64');
		writeFileSync(path, png, { flag: 'wx' });
		reply({
			result: { monitor: monitor ?? 0, path, bytes: png.length },
		});
	} else reply({ result: { ok: true } });
}
