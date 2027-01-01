import type { ToolCall } from '@svarness/ai';
import type { WidgetPort } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { tool_call as call, tool_reply } from '../test/tool-reply.ts';

function port() {
	const log: string[] = [];

	const widgets: WidgetPort = {
		sources: [
			{
				name: 'file',
				description: 'A workspace file.',
				args: {
					path: {
						type: 'string',
						required: true,
						description: 'Workspace path.',
					},
				},
			},
			{ name: 'git_status', description: 'Git status.', args: {} },
		],
		async watch(source, args) {
			log.push(`watch ${source} ${JSON.stringify(args)}`);

			if (args.path === 'boom') throw new Error('Cannot watch boom.');

			return 'Watching as widget 1. Current value:\nHello';
		},
		read(id) {
			log.push(`read ${id}`);

			return 'Hello\n\n(updated 3s ago)';
		},
		pin(id) {
			log.push(`pin ${id}`);

			return `Pinned widget ${id}.`;
		},
		unwatch(id) {
			log.push(`unwatch ${id}`);

			return `Stopped widget ${id}.`;
		},
	};

	return { widgets, log };
}

const run = (calls: ToolCall[], widgets?: WidgetPort) =>
	tool_reply('Done.', { calls, widgets });

test('widget tools are offered only with widgets, and describe the sources', async () => {
	const none = await run([
		call('a', 'watch', { source: 'file', args: {} }),
	]);

	expect(none.requests[0].tools).toBeUndefined();
	expect(none.results[0]).toEqual([
		true,
		'No workspace tools available.',
	]);

	const { widgets } = port();

	const offered = await run(
		[call('a', 'read_widget', { id: 1 })],
		widgets,
	);

	const tools = offered.requests[0].tools!;
	expect(tools.map((t) => t.name)).toEqual([
		'watch',
		'read_widget',
		'pin',
		'unwatch',
	]);
	expect(tools[0].description).toContain(
		'- file(path: Workspace path.): A workspace file.',
	);
	expect(tools[0].description).toContain(
		'- git_status(): Git status.',
	);
	expect(offered.requests[0].systemPrompt).toContain('read_widget');
});

test('watch, read_widget and unwatch run through the port and report telemetry', async () => {
	const { widgets, log } = port();

	const { results, events } = await run(
		[
			call('1', 'watch', {
				source: 'file',
				args: { path: 'greet.ts' },
			}),
			call('2', 'read_widget', { id: 1 }),
			call('3', 'pin', { id: 1 }),
			call('4', 'unwatch', { id: 1 }),
		],
		widgets,
	);

	expect(log).toEqual([
		'watch file {"path":"greet.ts"}',
		'read 1',
		'pin 1',
		'unwatch 1',
	]);
	expect(results).toEqual([
		[false, 'Watching as widget 1. Current value:\nHello'],
		[false, 'Hello\n\n(updated 3s ago)'],
		[false, 'Pinned widget 1.'],
		[false, 'Stopped widget 1.'],
	]);
	expect(
		events.filter((e) => e.type === 'tool_start').map((e) => e.name),
	).toEqual(['watch', 'read_widget', 'pin', 'unwatch']);
	expect(
		events
			.filter((e) => e.type === 'tool_end')
			.map((e) => e.is_error),
	).toEqual([false, false, false, false]);
});

test('invalid widget arguments and unknown sources are tool errors that never reach the port', async () => {
	const { widgets, log } = port();

	const bad = [
		call('1', 'watch', { source: 'file' }),
		call('2', 'watch', { source: 'file', args: 'greet.ts' }),
		call('3', 'watch', { source: 'file', args: { path: 5 } }),
		call('4', 'watch', { source: 'file', args: { path: 'a\nb' } }),
		call('5', 'watch', { source: 'file', args: {}, extra: 1 }),
		call('6', 'watch', { source: 'file', args: { 'a b': 'x' } }),
		call('7', 'read_widget', { id: '1' }),
		call('8', 'read_widget', { id: 1.5 }),
		call('9', 'unwatch', { id: 0 }),
		call('10', 'unwatch', {}),
		call('11', 'watch', { source: 'shell', args: { cmd: 'ls' } }),
	];

	const { results } = await run(bad, widgets);
	expect(log).toEqual([]);
	expect(results.every(([is_error]) => is_error)).toBe(true);
	expect(results[10][1]).toBe(
		'Unknown source "shell". Available: file, git_status.',
	);
	expect(results[0][1]).to_start_with('Invalid watch arguments');
});

test('a failing port call becomes a tool error with its own short message', async () => {
	const { widgets } = port();

	const { results } = await run(
		[
			call('1', 'watch', { source: 'file', args: { path: 'boom' } }),
			call('2', 'watch', {
				source: 'file',
				args: { path: 'x' },
			}),
		],
		{
			...widgets,
			read() {
				throw new Error('No live widget 4.');
			},
		},
	);

	expect(results[0]).toEqual([true, 'Cannot watch boom.']);
	expect(results[1][0]).toBe(false);

	const { results: read } = await run(
		[call('1', 'read_widget', { id: 4 })],
		{
			...widgets,
			read() {
				throw new Error('No live widget 4.');
			},
		},
	);

	expect(read).toEqual([[true, 'No live widget 4.']]);
});
