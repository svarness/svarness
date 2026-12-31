import { tick } from '@svarness/domain/testing';
import { describe, expect, test } from 'vite-plus/test';
import {
	capture_reload,
	reload_command,
	reopen_session,
	take_reload,
	until_stopped,
} from './reload.ts';

function fake_renderer() {
	const listeners = new Set<() => void>();
	const closed = Promise.withResolvers<unknown>();

	return {
		isDestroyed: false,
		once(_event: 'destroy', listener: () => void) {
			listeners.add(listener);
		},
		off(_event: 'destroy', listener: () => void) {
			listeners.delete(listener);
		},
		closed: closed.promise,
		destroy() {
			for (const listener of listeners) listener();

			listeners.clear();
			closed.resolve(undefined);
		},
	};
}

function reload_asked() {
	const result = reload_command({
		current_session: () => 'session-1',
	});

	if (result.kind === 'done') result.after?.();
}

describe('/reload stops the app it is in', () => {
	test('the app that closes itself stops as closed', async () => {
		take_reload();
		const renderer = fake_renderer();
		const stopping = until_stopped(renderer);

		renderer.destroy();

		expect(await stopping).toBe('closed');
	});

	test('/reload stops a running app without closing it', async () => {
		take_reload();
		const renderer = fake_renderer();
		const stopping = until_stopped(renderer);

		reload_asked();
		await tick();

		expect(await stopping).toBe('reload');
		expect(renderer.isDestroyed).toBe(false);
	});

	test('what /reload asked for is taken once', async () => {
		take_reload();
		const renderer = fake_renderer();
		const stopping = until_stopped(renderer);

		reload_asked();

		expect(await stopping).toBe('reload');
		expect(take_reload()).toBeUndefined();
	});

	test('/reload needs a session to open again', () => {
		expect(() => reload_command(undefined)).toThrow(
			'/reload is unavailable.',
		);
	});
});

describe('/reload opens the session it was in', () => {
	const reopen = (resume: string | undefined, saved: boolean) => {
		const resumed: string[] = [];

		const app = {
			database: 'state.db',
			conversation: { messages: [] },
			services: {
				workspace: 'workspace',
				current_session: () => resume ?? 'fresh',
				resume_session: (id: string) => void resumed.push(id),
			},
		};

		const carried = reopen_session(
			resume ? capture_reload(app) : undefined,
			{
				title: () =>
					saved ? { title: 'test', source: 'manual' } : undefined,
			},
			app,
		);

		return { resumed, carried };
	};

	test('a saved session is resumed, and the app says so', () => {
		expect(reopen('session-1', true)).toEqual({
			resumed: ['session-1'],
			carried: true,
		});
	});

	test('a session that was never saved starts fresh', () => {
		expect(reopen('session-1', false)).toEqual({
			resumed: [],
			carried: false,
		});
	});

	test('the first start has no session to open', () => {
		expect(reopen(undefined, true)).toEqual({
			resumed: [],
			carried: undefined,
		});
	});
});
