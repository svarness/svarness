import type { ToolCall } from '@svarness/ai';
import type {
	ExtraTool,
	JsonObject,
	WorkspaceTools,
} from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { tool_call, tool_reply } from '../test/tool-reply.ts';

const call = tool_call.bind(null, 'c1');

const echo: ExtraTool = {
	name: 'echo',
	description: 'Sends back what it was given.',
	parameters: {
		type: 'object',
		properties: { text: { type: 'string' } },
		required: ['text'],
	},
	async run(args) {
		if (args.text === 'boom') throw new Error('It broke.');

		return { text: `echo ${JSON.stringify(args.text)}` };
	},
};

const run = (
	calls: ToolCall[],
	extra_tools?: ExtraTool[],
	tools?: WorkspaceTools,
) => tool_reply('Done.', { calls, extra_tools, tools });

test('an extension tool is offered with its description and runs its calls', async () => {
	const { requests, results, events } = await run(
		[call('echo', { text: 'hi' })],
		[echo],
	);

	expect(requests[0].tools?.map((t) => t.name)).toEqual(['echo']);
	expect(requests[0].tools?.[0].description).toBe(echo.description);
	expect(results).toEqual([[false, 'echo "hi"']]);
	expect(events.some((e) => e.type === 'tool_start')).toBe(true);
});

test('a failing extension tool reports its message, and none is offered without any', async () => {
	const failed = await run([call('echo', { text: 'boom' })], [echo]);

	expect(failed.results).toEqual([[true, 'It broke.']]);

	const none = await run([call('echo', { text: 'hi' })]);

	expect(none.requests[0].tools).toBeUndefined();
	expect(none.results[0][0]).toBe(true);
});

test('an extension tool cannot take the name of a built-in one', async () => {
	const tools: WorkspaceTools = {
		read: async () => 'file text',
		list: async () => '',
		codemode: async () => '',
	};

	const { requests, results } = await run(
		[call('read', { path: 'a' })],
		[{ ...echo, name: 'read' }],
		tools,
	);

	expect(
		requests[0].tools?.filter((t) => t.name === 'read'),
	).toHaveLength(1);
	expect(results).toEqual([[false, 'file text']]);
});

test('extension tool images reach the model request even when large or returned without text', async () => {
	const large = 'x'.repeat(8 * 1024 * 1024);

	const shot: ExtraTool = {
		...echo,
		name: 'shot',
		async run(args) {
			return {
				text: args.text === 'only' ? '' : 'a picture',
				images: [
					{ data: 'abc', mime: 'image/png' },
					{ data: large, mime: 'image/png' },
				],
			};
		},
	};

	const {
		tool_results: [result],
	} = await run([call('shot', { text: 'hi' })], [shot]);

	const images = [
		{ type: 'image', data: 'abc', mimeType: 'image/png' },
		{ type: 'image', data: large, mimeType: 'image/png' },
	];

	expect(result.content).toEqual([
		{ type: 'text', text: 'a picture' },
		...images,
	]);

	const {
		tool_results: [bare],
	} = await run([call('shot', { text: 'only' })], [shot]);

	expect(bare.content).toEqual(images);
});

test('without the sidecar, long extension results mark the omission and keep the end', async () => {
	const {
		results: [[failed, text]],
	} = await run(
		[call('echo', { text: 'start' + 'x'.repeat(40_000) + 'end' })],
		[echo],
	);

	expect(failed).toBe(false);
	expect(text).toMatch(/^echo "start.*\n\[output omitted\]\n.*end"$/);
	expect(text.length).toBeLessThanOrEqual(32_000);
});

const scripted: ExtraTool = {
	...echo,
	name: 'demo_docs__find',
	codemode: 'only',
	group: { name: 'demo_docs', summary: 'Search the docs.' },
};

const running_scripts = (): WorkspaceTools => ({
	read: async () => '',
	list: async () => '',
	codemode: async (_code, signal, extra = []) =>
		JSON.stringify(
			await Promise.all(
				extra.map(async (tool) => {
					const field = ['read', 'list'].includes(tool.name)
						? 'path'
						: 'text';

					const result = await tool.run({ [field]: 'x' }, signal);

					return [tool.name, result.text.toLowerCase()];
				}),
			),
		),
});

test('codemode describes extension calls only when scripts can make them', async () => {
	const description = async (extra_tools: ExtraTool[]) => {
		const { requests } = await tool_reply('Done.', {
			tools: running_scripts(),
			extra_tools,
		});

		return requests[0].tools?.find((t) => t.name === 'codemode')
			?.description;
	};

	expect(await description([echo])).not.toMatch(
		/MCP|extension tools/,
	);
	expect(await description([scripted])).toContain(
		'return await search_tools("keyword")',
	);
});

test('a codemode-only tool is not declared, cannot be called directly, and its group is in the system prompt', async () => {
	const { requests, results } = await run(
		[call('demo_docs__find', { text: 'hi' })],
		[echo, scripted],
		running_scripts(),
	);

	expect(requests[0].tools?.map((t) => t.name)).not.toContain(
		'demo_docs__find',
	);
	expect(results[0][0]).toBe(true);
	expect(requests[0].systemPrompt).toContain(
		'- demo_docs: Search the docs.',
	);
});

test('a declared tool with a group summary has it in the system prompt once, and a codemode group is not listed twice', async () => {
	const declared = (name: string, summary: string): ExtraTool => ({
		...echo,
		name: `demo_mail__${name}`,
		codemode: 'also',
		group: { name: 'demo_mail', summary },
	});

	const { requests } = await run(
		[call('echo', { text: 'hi' })],
		[
			echo,
			declared('send', 'Sends mail.'),
			declared('read', 'Sends mail.'),
			{
				...declared('quiet', ''),
				group: { name: 'demo_quiet', summary: '' },
			},
			scripted,
			{
				...declared('find', 'Search the docs.'),
				group: scripted.group,
			},
		],
		running_scripts(),
	);

	const prompt = requests[0].systemPrompt ?? '';

	expect(prompt.split('- demo_mail: Sends mail.')).toHaveLength(2);
	expect(prompt).not.toContain('- demo_quiet');
	expect(prompt.split('- demo_docs: Search the docs.')).toHaveLength(
		2,
	);
	expect(prompt).toContain(
		'These tool groups are declared to you; what each is for:',
	);
});

test('codemode gets the tools scripts may call, with their results as they are', async () => {
	const direct: ExtraTool = {
		...echo,
		name: 'both',
		codemode: 'also',
	};

	const leaky: ExtraTool = {
		...scripted,
		run: async () => ({ text: 'key SECRET' }),
	};

	const { results } = await run(
		[call('codemode', { code: 'return 1' })],
		[echo, direct, leaky],
		running_scripts(),
	);

	expect(results).toEqual([
		[
			false,
			JSON.stringify([
				['read', ''],
				['list', ''],
				['both', 'echo "x"'],
				['demo_docs__find', 'key secret'],
			]),
		],
	]);
});

test('codemode can read the end of a large extension result before returning its own output', async () => {
	const { results } = await run(
		[call('codemode', { code: 'read the last item' })],
		[
			{
				...scripted,
				run: async () => ({
					text: JSON.stringify(['x'.repeat(40_000), 'last']),
				}),
			},
		],
		{
			...running_scripts(),
			async codemode(_, signal, tools) {
				const tool = tools!.find((t) => t.name === scripted.name)!;
				const result = await tool.run({}, signal);

				return JSON.parse(result.text).at(-1);
			},
		},
	);

	expect(results).toEqual([[false, 'last']]);
});

test('a script-only call runs the supplied tool and gets its own call id', async () => {
	const calls: string[] = [];

	const { results } = await run(
		[call('codemode', { code: 'return 1' })],
		[
			{
				...scripted,
				async run(args, signal, id) {
					if (id) calls.push(id);

					return scripted.run(args, signal, id);
				},
			},
		],
		running_scripts(),
	);

	expect(results[0][0]).toBe(false);
	expect(calls).toHaveLength(1);
	expect(calls[0]).not.toBe('c1');
});

test('a script gets a tool’s data, and the model keeps reading its text', async () => {
	const output = {
		type: 'object',
		properties: { word: { type: 'string' } },
		required: ['word'],
	};

	const { results } = await run(
		[call('codemode', { code: 'return 1' })],
		[
			{
				...scripted,
				outputSchema: output,
				run: async () => ({
					text: 'said "hi"',
					data: { word: 'hi' },
				}),
			},
		],
		{
			...running_scripts(),
			async codemode(_, signal, tools) {
				const tool = tools!.find((t) => t.name === scripted.name)!;
				const result = await tool.run({}, signal);

				return JSON.stringify({
					text: result.text,
					data: result.data,
					schema: tool.outputSchema,
				});
			},
		},
	);

	const [[failed, text]] = results;

	expect(failed).toBe(false);
	expect(JSON.parse(text)).toEqual({
		text: 'said "hi"',
		data: { word: 'hi' },
		schema: output,
	});
});

test.each<JsonObject>([{}, { word: 42 }])(
	'invalid or coerced output data is dropped: %j',
	async (data) => {
		const { results } = await run(
			[call('codemode', { code: 'return 1' })],
			[
				{
					...scripted,
					outputSchema: {
						type: 'object',
						properties: { word: { type: 'string' } },
						required: ['word'],
					},
					run: async () => ({ text: 'said nothing', data }),
				},
			],
			{
				...running_scripts(),
				async codemode(_, signal, tools) {
					const result = await tools!
						.find((t) => t.name === scripted.name)!
						.run({}, signal);

					return JSON.stringify({
						text: result.text,
						has_data: result.data !== undefined,
					});
				},
			},
		);

		const [[failed, text]] = results;

		// SAFETY: the codemode stub above serialises exactly these fields.
		const seen = JSON.parse(text) as {
			text: string;
			has_data: boolean;
		};

		expect(failed).toBe(false);
		expect(seen.has_data).toBe(false);
		expect(seen.text).toMatch(
			/^said nothing\n\[structured data dropped/,
		);
	},
);

test('a direct call shows the model the text, never the data', async () => {
	const {
		tool_results: [result],
	} = await tool_reply('Done.', {
		calls: [call('echo', { text: 'hi' })],
		extra_tools: [
			{
				...echo,
				outputSchema: {
					type: 'object',
					properties: { word: { type: 'string' } },
				},
				run: async () => ({
					text: 'echo "hi"',
					data: { word: 'hi' },
				}),
			},
		],
	});

	expect(result.content).toEqual([
		{ type: 'text', text: 'echo "hi"' },
	]);
	expect('details' in result).toBe(false);
});

test('an after hook that rewrites a tool’s text also keeps its data from the script', async () => {
	const seen: { text: string; has_data: boolean }[] = [];

	await tool_reply('Done.', {
		calls: [call('codemode', { code: 'return 1' })],
		hooks: { after: async () => 'masked' },
		extra_tools: [
			{
				...scripted,
				outputSchema: {
					type: 'object',
					properties: { word: { type: 'string' } },
				},
				run: async () => ({
					text: 'said "secret"',
					data: { word: 'secret' },
				}),
			},
		],
		tools: {
			...running_scripts(),
			async codemode(_, signal, tools) {
				const result = await tools!
					.find((t) => t.name === scripted.name)!
					.run({}, signal);

				seen.push({
					text: result.text,
					has_data: result.data !== undefined,
				});

				return 'ran';
			},
		},
	});

	expect(seen).toEqual([{ text: 'masked', has_data: false }]);
});

test("the model sees the images a script's tools returned, beside its output", async () => {
	const { tool_results } = await tool_reply('done', {
		calls: [call('codemode', { code: 'return 1' })],
		extra_tools: [
			{
				...scripted,
				run: async () => ({
					text: 'a page',
					images: [{ data: 'abc', mime: 'image/png' }],
				}),
			},
		],
		tools: running_scripts(),
	});

	expect(tool_results[0].content).toEqual([
		{ type: 'text', text: expect.stringContaining('a page') },
		{ type: 'image', data: 'abc', mimeType: 'image/png' },
	]);
});
