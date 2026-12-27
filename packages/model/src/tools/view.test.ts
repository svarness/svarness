import type { ToolCall } from '@svarness/ai';
import type { ViewPort } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { tool_call as call, tool_reply } from '../test/tool-reply.ts';

const run = (calls: ToolCall[], views?: ViewPort) =>
	tool_reply('Done.', { calls, views });

function port() {
	const log: string[] = [];

	const views: ViewPort = {
		async create(name, template, script) {
			log.push(`${name}|${template}|${script}`);

			if (template.includes('globalThis'))
				return {
					text: 'Template rejected; nothing was shown.',
					is_error: true,
				};

			if (name === 'boom') throw new Error('This reply has ended.');

			return { text: `Rendered "${name}".`, is_error: false };
		},
	};

	return { views, log };
}

const args = {
	name: 'Lines',
	template: '<Text>{data.n}</Text>',
	script: 'return {n: 1}',
};

test('create_view is offered only with views, with the views prompt', async () => {
	const none = await run([call('a', 'create_view', args)]);
	expect(none.requests[0].tools).toBeUndefined();
	expect(none.requests[0].systemPrompt).not.toContain('create_view');
	const { views } = port();
	const offered = await run([call('a', 'create_view', args)], views);
	expect(offered.requests[0].tools!.map((t) => t.name)).toEqual([
		'create_view',
	]);
	const prompt = offered.requests[0].systemPrompt!;

	for (const part of [
		'create_view',
		'Progress(value, max, label)',
		'{#each list as item, i (key)}',
		'toFixed',
		'Example:',
	])
		expect(prompt).toContain(part);
});

test('create_view runs through the port; a rejection is a tool error', async () => {
	const { views, log } = port();
	const name = '𐐀'.repeat(64);

	const { results, events } = await run(
		[
			call('1', 'create_view', { ...args, name: ` ${name} ` }),
			call('2', 'create_view', {
				...args,
				template: '<Text>{globalThis}</Text>',
			}),
			call('3', 'create_view', { ...args, name: 'boom' }),
		],
		views,
	);

	expect(log).toHaveLength(3);
	expect(results).toEqual([
		[false, `Rendered "${name}".`],
		[true, 'Template rejected; nothing was shown.'],
		[true, 'This reply has ended.'],
	]);
	expect(
		events.filter((e) => e.type === 'tool_start').map((e) => e.name),
	).toEqual(['create_view', 'create_view', 'create_view']);
});

test('invalid create_view arguments never reach the port', async () => {
	const { views, log } = port();

	const bad = [
		{ name: 'Lines', template: 'x' },
		{ ...args, extra: 1 },
		{ ...args, name: '' },
		{ ...args, name: '𐐀'.repeat(65) },
		{ ...args, template: 5 },
		{ ...args, template: 'x'.repeat(8193) },
		{ ...args, script: ' ' },
		{ ...args, script: 'x'.repeat(16_385) },
		{ ...args, script: 'return 1\0' },
	];

	const { results } = await run(
		bad.map((a, i) => call(String(i), 'create_view', a)),
		views,
	);

	expect(log).toEqual([]);
	expect(results.every(([is_error]) => is_error)).toBe(true);
	expect(results[0][1]).toStartWith('Invalid create_view arguments');
	expect(results.map(([, text]) => text)).toEqual([
		expect.stringContaining('script is required'),
		expect.stringContaining('unknown argument "extra"'),
		expect.stringContaining('name is empty'),
		expect.stringContaining('name is 65 characters'),
		expect.stringContaining('template is required'),
		expect.stringContaining('template is 8193 bytes'),
		expect.stringContaining('script is empty'),
		expect.stringContaining('script is 16385 characters'),
		expect.stringContaining('script contains a NUL'),
	]);
});
