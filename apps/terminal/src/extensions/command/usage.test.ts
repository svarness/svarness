import type { ExtensionSession } from '@svarness/domain/harness-api';
import { expect, test, vi } from 'vite-plus/test';
import { live_extension_session } from '../../test/extensions.ts';

const request = {
	started_at: 100,
	ended_at: 130,
	input_tokens: 12,
	output_tokens: 5,
	cache_read_tokens: 3,
	cache_write_tokens: 0,
	cost_usd: 0.25,
};

async function usage_command() {
	const session = await live_extension_session({
		async reply({ on_event }) {
			on_event({ type: 'text', delta: 'done' });
			on_event({ type: 'request', ...request });
		},
	});

	const { slot } = session;
	let active: ExtensionSession;
	await slot.found.register((api) => {
		api.register_command({
			name: 'totals',
			description: 'Read session totals',
			run(_, ctx) {
				active = ctx.session!;
			},
		});
	});

	async function command() {
		await slot.run('totals', '');

		return active;
	}

	return { ...session, command };
}

test('a slash command reads frozen session totals, including agents and side costs but no log details', async () => {
	const { chat, command, services, stores, slot } =
		await usage_command();

	const context = await command();
	await chat.send('private prompt');
	const usage = vi.spyOn(stores.observability, 'usage');
	const initial = context.usage();
	expect(initial).not.toBe(usage.mock.results[0].value.totals);
	expect(initial.turns).toBe(1);
	expect(() => Object.assign(initial, { turns: 42 })).toThrow();

	const { workspace } = services;
	const id = services.current_session();
	stores.history.save_agent(workspace, id, 'child', 'reviewer', [
		{ role: 'user', text: 'private task' },
	]);
	const child = { workspace, session_id: 'child' };
	stores.observability.record(child, 0, {
		type: 'request',
		...request,
		error: 'private provider error',
	});
	stores.observability.record(child, 0, {
		type: 'tool_end',
		call_id: 'private',
		name: 'read',
		started_at: 130,
		ended_at: 140,
		is_error: true,
		result_bytes: 1,
	});
	stores.observability.end_turn(child);

	for (const session of [id, 'child'])
		stores.observability.record_side(
			workspace,
			session,
			'naming',
			request,
		);

	stores.history.save_agent(workspace, 'child', 'worker', 'tester', [
		{ role: 'user', text: 'nested task' },
	]);
	stores.observability.record_side(
		workspace,
		'worker',
		'suggestion',
		request,
	);

	const detail = vi.fn((name: string): string => {
		throw new Error(`Unexpected lookup for ${name}`);
	});

	await slot.found.register((api) =>
		api.register_usage_detail(detail),
	);
	expect(context.usage()).toStrictEqual({
		turns: 2,
		requests: 2,
		tools: 1,
		tool_errors: 1,
		input_tokens: 60,
		output_tokens: 25,
		cache_read_tokens: 15,
		cost_usd: 1.25,
		duration_ms: 70,
	});
	expect(initial.cost_usd).toBe(0.25);
	expect(detail).not.toHaveBeenCalled();

	detail.mockReturnValue('external 25ms');
	const summary = services.usage('session', 'by_model');
	expect(summary.totals).toEqual(context.usage());
	expect(summary.tools).toEqual([
		{ name: 'read', calls: 1, errors: 1, avg_ms: 10 },
	]);
	expect(summary.side).toMatchObject([
		{ kind: 'naming', requests: 2, cost_usd: 0.5 },
		{ kind: 'suggestion', requests: 1, cost_usd: 0.25 },
	]);
	expect(summary.agents).toMatchObject([
		{
			name: 'reviewer',
			requests: 1,
			cost_usd: 0.5,
			detail: 'external 25ms',
		},
		{ id: 'worker', name: 'tester', requests: 0, cost_usd: 0.25 },
	]);
	expect(summary.models).toMatchObject([{ cost_usd: 1.25 }]);
	expect(services.usage('workspace').totals.cost_usd).toBe(1.25);

	stores.history.save_agent(workspace, id, 'other', 'reviewer', [
		{ role: 'user', text: 'another task' },
	]);

	const repeated = services
		.usage('session')
		.agents!.filter((a) => a.name === 'reviewer');

	expect(repeated.map((a) => a.detail)).toEqual([
		undefined,
		undefined,
	]);
});

test('usage never follows a session switch or revives when the session resumes', async () => {
	const { chat, command, services, slot } = await usage_command();
	await chat.send('first');
	await chat.send('follow-up');
	const id = services.current_session();
	const first = await command();
	services.new_session();
	expect(() => first.usage()).toThrow();
	const second = await command();
	expect(second.usage().requests).toBe(0);
	await chat.send('second');
	expect(second.usage().requests).toBe(1);
	services.resume_session(id);
	expect(() => first.usage()).toThrow();
	expect(() => second.usage()).toThrow();
	const resumed = await command();
	expect(resumed.usage().requests).toBe(2);
	slot.found.dispose();
	expect(() => resumed.usage()).toThrow();
});
