import { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, assert, expect, test, vi } from 'vite-plus/test';
import { LspClient, StartError } from './client.ts';

const fake = fileURLToPath(
	new URL('../test/fake-server.ts', import.meta.url),
);

const uri = 'file:///work/a.ts';
const started: LspClient[] = [];

async function client(env: Record<string, string> = {}) {
	const made = new LspClient({
		command: process.execPath,
		args: [fake],
		root_uri: 'file:///work',
		language_id: () => 'typescript',
		env: { ...process.env, ...env },
	});

	started.push(made);
	await made.start();

	return made;
}

afterEach(async () => {
	await Promise.all(started.splice(0).map((c) => c.stop()));
});

test('an empty list for the current text is a clean result', async () => {
	const c = await client();

	c.open(uri, 'const x = 1;');
	expect(await c.diagnostics(uri, 2000)).toEqual([]);
});

test('diagnostics come back with their position and message', async () => {
	const c = await client();

	c.open(uri, 'ERROR');
	const found = await c.diagnostics(uri, 2000);

	expect(found).toHaveLength(1);
	expect(found![0].message).toBe('bad');
});

test('nothing before the deadline is null, not a clean list', async () => {
	const c = await client();

	c.open(uri, 'SILENT');
	expect(await c.diagnostics(uri, 100)).toBeNull();
});

test('a new text gets a new version and drops the old diagnostics', async () => {
	const c = await client();

	c.open(uri, 'ERROR');
	expect(await c.diagnostics(uri, 2000)).toHaveLength(1);
	c.open(uri, 'SILENT');
	expect(await c.diagnostics(uri, 100)).toBeNull();
	c.open(uri, 'fixed');
	expect(await c.diagnostics(uri, 2000)).toEqual([]);
});

test('diagnostics for an earlier version never answer for the current text', async () => {
	const c = await client();

	c.open(uri, 'STALE');
	expect(await c.diagnostics(uri, 2000)).toEqual([]);
});

test('pull diagnostics are used when the server offers them', async () => {
	const c = await client({ FAKE_PULL: '1' });

	c.open(uri, 'ERROR');
	expect(await c.diagnostics(uri, 2000)).toHaveLength(1);
	c.open(uri, 'fine');
	expect(await c.diagnostics(uri, 2000)).toEqual([]);
});

test('a document that was never opened has no result', async () => {
	const c = await client();

	expect(await c.diagnostics(uri, 50)).toBeNull();
});

test('hover, definition, references and symbols are parsed', async () => {
	const c = await client();
	const at = { line: 0, character: 0 };

	c.open(uri, 'x');
	expect((await c.hover(uri, at))?.contents).toBe('a number');
	expect(await c.definition(uri, at)).toHaveLength(1);
	expect(await c.references(uri, at, true)).toHaveLength(2);
	const [thing] = await c.document_symbols(uri);

	expect(thing.name).toBe('Thing');
	expect(thing.children?.[0].name).toBe('run');
});

test('a server request buffered until after shutdown does not crash the client', async () => {
	const c = await client();
	using kill = vi.spyOn(ChildProcess.prototype, 'kill');

	const body = JSON.stringify({
		jsonrpc: '2.0',
		id: 42,
		method: 'client/registerCapability',
	});

	const frame = Buffer.from(
		`Content-Length: ${body.length}\r\n\r\n${body}`,
	);

	await c.stop();
	const server = kill.mock.contexts[0];
	assert.instanceOf(server, ChildProcess);
	expect(() => server.stdout!.emit('data', frame)).not.toThrow();
});

test('a missing command fails the start with its code', async () => {
	const c = new LspClient({
		command: 'svarness-no-such-server',
		args: [],
		root_uri: 'file:///work',
		language_id: () => 'typescript',
	});

	const error = await c.start().catch((e) => e);

	expect(error).toBeInstanceOf(StartError);
	expect(error.code).toBe('ENOENT');
});
