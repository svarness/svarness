import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdtempDisposableSync,
	readFileSync,
	symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type {
	ExtensionContext,
	ExtensionEvents,
	ExtensionJsonObject,
	ExtensionSlashCommand,
	ExtensionTool,
} from 'svarness';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import desktop from './extension.ts';
import { desktop_executable } from './session.ts';

const pixel =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function harness(consent: 'allow' | 'wait' | 'deny' = 'allow') {
	const dir = mkdtempDisposableSync(join(tmpdir(), 'desktop-test-'));
	const events: Partial<ExtensionEvents> = {};
	onTestFinished(() => {
		events.dispose?.();
		vi.unstubAllEnvs();
		dir.remove();
	});
	const helper = join(dir.path, 'helper.ts');
	copyFileSync(new URL('../test/helper.ts', import.meta.url), helper);
	chmodSync(helper, 0o700);
	// Even a fallback to `desktop` on PATH must never reach a real helper.
	symlinkSync(process.execPath, join(dir.path, 'node'));
	vi.stubEnv('PATH', dir.path);
	vi.stubEnv('TMPDIR', dir.path);
	vi.stubEnv('SVARNESS_DESKTOP_BIN', helper);
	vi.stubEnv('FAKE_DESKTOP_PNG', pixel);
	vi.stubEnv('FAKE_DESKTOP_CONSENT', consent);

	const notify = vi.fn();
	let command!: ExtensionSlashCommand;
	let tools: readonly ExtensionTool[] = [];
	desktop({
		notify,
		on(event, handler) {
			events[event] = handler;
		},
		register_command(entry) {
			command = entry;
		},
		register_tools(entries) {
			tools = entries;
		},
	});
	const signal = new AbortController().signal;

	// SAFETY: /desktop only reads the abort signal from the command context.
	const run = (args: string) =>
		command.run(args, { signal } as ExtensionContext);

	return {
		notify,
		run,
		async open(mode: 'view' | 'start') {
			await run(mode);
			await expect.poll(() => tools.length).toBeGreaterThan(0);
		},
		names: () => tools.map(({ name }) => name),
		call(name: string, args: ExtensionJsonObject, abort = signal) {
			return tools
				.find((tool) => tool.name === name)!
				.run(args, abort);
		},
		requests: () =>
			readFileSync(join(dir.path, 'requests'), 'utf8')
				.trim()
				.split('\n')
				.map((line) => JSON.parse(line)),
		switch: () =>
			events.session_end!({
				id: 'old',
				workspace: dir.path,
				signal,
				reason: 'switch',
			}),
		dispose: () => events.dispose!(),
	};
}

test('the explicit override wins over the matching package binary, then PATH', () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'desktop-bin-'));
	const report = vi.spyOn(process.report, 'getReport');
	onTestFinished(() => {
		report.mockRestore();
		vi.unstubAllEnvs();
	});
	const linux = join(dir.path, 'desktop.elf');
	const windows = join(dir.path, 'desktop.exe');
	vi.stubEnv('SVARNESS_DESKTOP_BIN', undefined);
	expect(desktop_executable(dir.path, 'linux', 'x64')).toBe(
		'desktop',
	);
	symlinkSync(process.execPath, linux);
	symlinkSync(process.execPath, windows);
	report.mockReturnValue({ header: {} });
	expect(desktop_executable(dir.path, 'linux', 'x64')).toBe(
		'desktop',
	);
	report.mockReturnValue({ header: { glibcVersionRuntime: '2.33' } });
	expect(desktop_executable(dir.path, 'linux', 'x64')).toBe(
		'desktop',
	);
	report.mockReturnValue({ header: { glibcVersionRuntime: '2.34' } });
	expect(desktop_executable(dir.path, 'linux', 'x64')).toBe(linux);
	expect(desktop_executable(dir.path, 'win32', 'x64')).toBe(windows);
	expect(desktop_executable(dir.path, 'linux', 'arm64')).toBe(
		'desktop',
	);
	expect(desktop_executable(dir.path, 'darwin', 'x64')).toBe(
		'desktop',
	);
	vi.stubEnv('SVARNESS_DESKTOP_BIN', process.execPath);
	expect(desktop_executable(dir.path, 'linux', 'x64')).toBe(
		process.execPath,
	);
});

test('a missing helper reports recovery without enabling tools', async () => {
	const app = harness();
	vi.stubEnv('SVARNESS_DESKTOP_BIN', undefined);
	await app.run('view');
	await expect
		.poll(() => app.notify.mock.calls)
		.toContainEqual([
			expect.stringMatching(/PATH.*SVARNESS_DESKTOP_BIN/),
		]);
	expect(app.names()).toEqual([]);
	expect(await app.run('status')).toContain('off');
});

test('/desktop view returns PNG bytes and removes temporary screenshots even after an error', async () => {
	const app = harness();
	await app.open('view');
	expect(app.notify).toHaveBeenCalledWith(
		expect.stringContaining('Sharing screenshots only'),
	);
	expect(app.names()).toEqual([
		'desktop_monitors',
		'desktop_screenshot',
	]);
	await expect(
		app.call('desktop_screenshot', { monitor: 9 }),
	).rejects.toThrow('monitor 9');
	const shot = await app.call('desktop_screenshot', { monitor: 0 });
	expect(shot.images).toEqual([{ mime: 'image/png', data: pixel }]);
	expect(shot.text).toContain('1 × 1');
	const [args, probe, failed, saved] = app.requests();
	expect(args).toEqual(['serve']);
	expect(probe.op).toBe('monitors');

	for (const { path } of [failed, saved])
		expect(existsSync(dirname(path))).toBe(false);
});

test('/desktop start sends concurrent pointer and keyboard actions in order on one session', async () => {
	const app = harness();
	await app.open('start');
	await Promise.all([
		app.call('desktop_click', { x: 0, y: 0, button: 'right' }),
		app.call('desktop_type', { text: 'hello\nworld' }),
		app.call('desktop_key', { chord: 'ctrl+a' }),
	]);
	const id = expect.any(Number);
	expect(app.requests()).toEqual([
		['serve', '--pointer', '--keyboard'],
		{ id, op: 'monitors' },
		{ id, op: 'click', x: 0, y: 0, button: 'right' },
		{ id, op: 'type', text: 'hello\nworld' },
		{ id, op: 'key', chord: 'ctrl+a' },
	]);
});

test.each(['stop', 'abort', 'switch', 'dispose'])(
	'%s cancels the active request without sending queued input',
	async (end) => {
		const app = harness();
		await app.open('start');
		const active = new AbortController();

		const results = Promise.allSettled([
			app.call('desktop_type', { text: 'block' }, active.signal),
			app.call('desktop_key', { chord: 'enter' }),
		]);

		await expect.poll(() => app.requests()[2]?.text).toBe('block');

		if (end === 'stop') await app.run('stop');
		else if (end === 'abort') active.abort();
		else if (end === 'switch') await app.switch();
		else app.dispose();

		expect(await results).toMatchObject([
			{ status: 'rejected' },
			{ status: 'rejected' },
		]);
		expect(app.requests()).toHaveLength(3);
		expect(app.names()).toEqual([]);
		expect(await app.run('status')).toContain('off');
	},
);

test('/desktop stop can cancel a pending portal prompt', async () => {
	const app = harness('wait');
	expect(await app.run('start')).toContain(
		'Waiting for desktop access',
	);
	await expect.poll(() => app.requests()[1]?.op).toBe('monitors');
	expect(app.names()).toEqual([]);
	await app.run('stop');
	expect(await app.run('status')).toContain('off');
	expect(app.notify).not.toHaveBeenCalled();
});

test('denied access surfaces the helper error without publishing tools', async () => {
	const app = harness('deny');
	await app.run('start');
	await expect
		.poll(() => app.notify.mock.calls)
		.toContainEqual([
			expect.stringContaining('Portal access denied'),
		]);
	expect(app.names()).toEqual([]);
});

const bad_reply = /desktop response|response from desktop/i;

test.each([
	['exit', /exited/],
	['wrong-id', bad_reply],
	['malformed', bad_reply],
] as const)(
	'helper failure (%s) withdraws tools and notifies the user',
	async (text, error) => {
		const app = harness();
		await app.open('start');
		await expect(app.call('desktop_type', { text })).rejects.toThrow(
			error,
		);
		expect(app.names()).toEqual([]);
		expect(app.notify).toHaveBeenCalledWith(
			expect.stringMatching(error),
		);
	},
);
