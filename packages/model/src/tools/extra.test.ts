import type { ToolCall } from '@svarness/ai';
import type {
	ExtraTool,
	JsonObject,
	ReplyInput,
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

const scripted: ExtraTool = {
	...echo,
	name: 'demo_docs__find',
	codemode: 'only',
	group: { name: 'demo_docs', summary: 'Search the docs.' },
};

const word_schema = {
	type: 'object',
	properties: { word: { type: 'string' } },
	required: ['word'],
};

const run = (
	calls: ToolCall[],
	extra_tools?: ExtraTool[],
	tools?: WorkspaceTools,
) => tool_reply('Done.', { calls, extra_tools, tools });

const running_scripts = (
	codemode?: WorkspaceTools['codemode'],
): WorkspaceTools => ({
	read: async () => '',
	list: async () => '',
	codemode:
		codemode ??
		(async (_code, signal, extra = []) =>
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
			)),
});

async function run_script_tool(
	tool: ExtraTool,
	hooks?: ReplyInput['hooks'],
) {
	let captured:
		| { text: string; data: unknown; schema: unknown }
		| undefined;

	const reply = await tool_reply('Done.', {
		calls: [call('codemode', { code: 'return 1' })],
		extra_tools: [tool],
		hooks,
		tools: running_scripts(async (_, signal, tools) => {
			const target = tools!.find((t) => t.name === tool.name)!;
			const result = await target.run({}, signal);

			captured = {
				text: result.text,
				data: result.data,
				schema: target.outputSchema,
			};

			return result.text;
		}),
	});

	return { ...reply, captured: captured! };
}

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

	const images = [
		{ type: 'image', data: 'abc', mimeType: 'image/png' },
		{ type: 'image', data: large, mimeType: 'image/png' },
	];

	const {
		tool_results: [result],
	} = await run([call('shot', { text: 'hi' })], [shot]);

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

test('codemode gets only scriptable tools with fresh call ids and unclipped results', async () => {
	const call_ids: string[] = [];

	const direct: ExtraTool = {
		...echo,
		name: 'both',
		codemode: 'also',
	};

	const large_tail = 'x'.repeat(40_000) + 'tail';

	const script_only: ExtraTool = {
		...scripted,
		run: async (_args, _signal, id) => {
			if (id) call_ids.push(id);

			return { text: large_tail };
		},
	};

	const { results } = await run(
		[call('codemode', { code: 'return 1' })],
		[echo, direct, script_only],
		running_scripts(),
	);

	const [[failed, text]] = results;
	expect(failed).toBe(false);
	expect(call_ids).toHaveLength(1);
	expect(call_ids[0]).not.toBe('c1');
	expect(text).toContain('["both","echo \\"x\\""]');
	expect(text).not.toContain('"echo"');
	expect(text).toContain('tail');
});

test('a script gets validated structured data, while a direct call shows only text', async () => {
	const { captured } = await run_script_tool({
		...scripted,
		outputSchema: word_schema,
		run: async () => ({ text: 'said "hi"', data: { word: 'hi' } }),
	});

	expect(captured).toEqual({
		text: 'said "hi"',
		data: { word: 'hi' },
		schema: word_schema,
	});

	const {
		tool_results: [direct],
	} = await tool_reply('Done.', {
		calls: [call('echo', { text: 'hi' })],
		extra_tools: [
			{
				...echo,
				outputSchema: word_schema,
				run: async () => ({
					text: 'echo "hi"',
					data: { word: 'hi' },
				}),
			},
		],
	});

	expect(direct.content).toEqual([
		{ type: 'text', text: 'echo "hi"' },
	]);
	expect('details' in direct).toBe(false);
});

test.each<JsonObject>([{}, { word: 42 }])(
	'invalid or coerced output data is dropped: %j',
	async (data) => {
		const { captured } = await run_script_tool({
			...scripted,
			outputSchema: word_schema,
			run: async () => ({ text: 'said nothing', data }),
		});

		expect(captured.data).toBeUndefined();
		expect(captured.text).toMatch(
			/^said nothing\n\[structured data dropped/,
		);
	},
);

test('an after hook that rewrites a tool’s text also keeps its data from the script', async () => {
	const { captured } = await run_script_tool(
		{
			...scripted,
			outputSchema: word_schema,
			run: async () => ({
				text: 'said "secret"',
				data: { word: 'secret' },
			}),
		},
		{ after: async () => 'masked' },
	);

	expect(captured.text).toBe('masked');
	expect(captured.data).toBeUndefined();
});

test("the model sees the images a script's tools returned, beside its output", async () => {
	const { tool_results } = await run_script_tool({
		...scripted,
		run: async () => ({
			text: 'a page',
			images: [{ data: 'abc', mime: 'image/png' }],
		}),
	});

	expect(tool_results[0].content).toEqual([
		{ type: 'text', text: 'a page' },
		{ type: 'image', data: 'abc', mimeType: 'image/png' },
	]);
});
