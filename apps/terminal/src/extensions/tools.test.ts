import {
	scripted_assistant_message,
	scripted_tool_call,
} from '@svarness/ai/testing';
import { commands } from '@svarness/app/commands/commands';
import { test_stores } from '@svarness/app/test/stores';
import { Conversation, transcript_text } from '@svarness/core';
import type {
	ExtensionContext,
	ExtensionTool,
	ExtensionToolCall,
} from '@svarness/domain/harness-api';
import { create_workspace_tools } from '@svarness/local';
import { bind_model, run_call } from '@svarness/model';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { extension_workspace } from '../test/extensions.ts';
import {
	extension_ports,
	extension_report,
	extension_tools,
	offline_extensions,
	session_commands,
	start_extensions,
	type ExtensionRuntime,
} from './index.ts';

const live = { auth_path: '/w/auth.json', cwd: '/w' };

const names = (runtime: ExtensionRuntime) =>
	extension_tools(runtime).map((tool) => tool.name);

const echo = (name: string, text = name): ExtensionTool => ({
	name,
	description: 'Echo.',
	parameters: { type: 'object', properties: {} },
	run: async () => ({ text }),
});

test("every extension's tools are collected in registration order", async () => {
	const runtime = offline_extensions();
	const { found } = runtime.user;
	await found.register((api) => {
		api.register_tool(echo('one'));
		api.register_tool(echo('two'));
	});
	await found.register((api) => api.register_tool(echo('three')));

	expect(names(runtime)).toEqual(['one', 'two', 'three']);
});

test('direct tool rows keep their masked label through reload without renaming calls', async () => {
	const runtime = offline_extensions();
	const name = 'catalog_lookup';
	const seen: string[] = [];
	const output = '{"count":42}';
	await runtime.user.found.register((api) => {
		api.register_tool(echo('plain'));
		api.register_tool({
			...echo(name),
			label: 'Find secret',
			expandable: true,
		});
		api.on('tool_result', (call) => {
			seen.push(call.name);

			if (call.name === name) return { text: output };
		});
	});

	const steps = [
		scripted_assistant_message(
			[scripted_tool_call('plain', {}), scripted_tool_call(name, {})],
			{ stopReason: 'toolUse' },
		),
		scripted_assistant_message('Done.'),
	];

	const chat = new Conversation({
		model: bind_model(async () => steps.shift()!),
		...extension_ports(runtime),
		redact: (text) => text.replace('secret', 'masked'),
	});

	onTestFinished(() => chat.dispose());
	await chat.send('go');
	const reply = chat.messages[1];
	expect(seen).toEqual(['plain', name]);
	expect(reply.telemetry?.tools.map((t) => t.name)).toEqual(seen);
	expect(reply.tool_context?.messages.at(-1)).toMatchObject({
		toolName: name,
		content: [{ type: 'text', text: output }],
	});
	expect(JSON.stringify(reply.tool_context)).not.toContain('Find');
	expect(transcript_text(reply)).toContain(`Ran \`${name}\``);
	const { history } = test_stores();
	history.save('w', 's', chat.messages);
	runtime.user.found.dispose();
	expect(history.load('w', 's')![1].commands).toMatchObject([
		{ tool: name, command: 'Find masked', output },
	]);
});

test('transforms follow the user across tool rounds and switch pairs on steering', async () => {
	const runtime = offline_extensions();
	const streams = new Map<object, string | undefined>();
	await runtime.user.found.register((api) => {
		api.register_tool(echo('lookup'));
		api.on('message_transform', ({ assistant }) => ({
			assistant: assistant.toUpperCase(),
		}));
		api.on(
			'message_transform',
			({ user, assistant, final, stream, model_text }) => {
				streams.set(stream, model_text);

				if (final) return { user: user + '!' };

				return { assistant: user + ': ' + assistant };
			},
		);
	});
	const steps = ['one', 'two', 'three'];

	const chat = new Conversation({
		...extension_ports(runtime),
		model: bind_model(async (_, _signal, write) => {
			const text = steps.shift()!;
			write?.(text);

			if (text === 'two') chat.enqueue('next', [], 'steer');

			if (!steps.length) return scripted_assistant_message(text);

			return scripted_assistant_message(
				[{ type: 'text', text }, scripted_tool_call('lookup', {})],
				{ stopReason: 'toolUse' },
			);
		}),
	});

	onTestFinished(() => {
		chat.dispose();
		runtime.user.found.dispose();
	});
	await chat.send_batch([{ text: 'first' }], {
		provider: 'openai',
		model: 'example',
		part: { type: 'input_file', file_id: 'file-123' },
		model_text: 'Inspect the document',
	});
	expect([...streams.values()]).toEqual([
		'Inspect the document',
		'Inspect the document',
		undefined,
	]);
	const { history } = test_stores();
	history.save('w', 's', chat.messages);
	chat.restore(history.load('w', 's')!);
	const [first, reply, next, answer] = chat.messages;
	expect([first.text, next.text, answer.text.trim()]).toEqual([
		'first!!',
		'next!',
		'next: THREE',
	]);
	expect(reply.text).toContain('first: ONE');
	expect(reply.text).toContain('first!: TWO');
	expect(reply.tool_context?.messages).toMatchObject([
		{ content: [{ text: 'first: ONE' }, { type: 'toolCall' }] },
		{ role: 'toolResult' },
		{ content: [{ text: 'first!: TWO' }, { type: 'toolCall' }] },
		{ role: 'toolResult' },
	]);
});

test.each(['tool_call', 'tool_result'] as const)(
	'Stop ends the turn while a %s handler is still pending',
	async (event) => {
		const runtime = offline_extensions();
		const entered = Promise.withResolvers<AbortSignal>();
		const pending = Promise.withResolvers<void>();
		const tool = echo('lookup');
		const run = vi.spyOn(tool, 'run');
		await runtime.user.found.register((api) => {
			api.register_tool(tool);
			api.on(event, (_: ExtensionToolCall, ctx: ExtensionContext) => {
				entered.resolve(ctx.signal);

				return pending.promise;
			});
		});

		const requests = [
			scripted_assistant_message([scripted_tool_call('lookup', {})], {
				stopReason: 'toolUse',
			}),
		];

		const chat = new Conversation({
			model: bind_model(async (_, _signal, on_text) => {
				const request = requests.shift();

				if (request) return request;
				on_text?.('Next turn.');

				return scripted_assistant_message('Next turn.');
			}),
			...extension_ports(runtime),
		});

		onTestFinished(() => {
			pending.resolve();
			chat.dispose();
			runtime.user.found.dispose();
		});

		const turn = chat.send('go');
		const signal = await entered.promise;
		chat.stop();
		await turn;
		expect(signal.aborted).toBe(true);
		expect(chat.phase).toBe('idle');
		expect(chat.messages.at(-1)?.text).toContain('Stopped');
		expect(chat.messages.at(-1)?.tool_context).toBeUndefined();
		expect(run).toHaveBeenCalledTimes(event === 'tool_call' ? 0 : 1);
		await chat.send('continue');
		expect(chat.messages.at(-1)?.text).toBe('Next turn.');
	},
);

test('an extension that only registers a command offers no tools', async () => {
	const runtime = offline_extensions();
	await runtime.user.found.register((api) =>
		api.register_command({
			name: 'hello',
			description: 'Say hello',
			run: () => 'Hello',
		}),
	);
	expect(extension_tools(runtime)).toEqual([]);
});

test('duplicate tools fail registration without replacing the first owner, live or offline', async () => {
	for (const runtime of [
		start_extensions(live),
		offline_extensions(),
	]) {
		const register = (file: string) =>
			runtime.user.found.register(
				(api) => api.register_tool(echo('same', file)),
				file,
			);

		await register('a');
		await expect(register('b')).rejects.toThrow(
			'Tool name "same" is already taken.',
		);
		expect(names(runtime)).toEqual(['same']);
		const [tool] = extension_tools(runtime);
		expect(await tool.run({}, new AbortController().signal)).toEqual({
			text: 'a',
		});
	}
});

test('tool sources read the workspace of the runtime that registered them', async () => {
	const runtime = start_extensions(live);
	const offline = offline_extensions();

	for (const { user } of [runtime, offline])
		await user.found.register((api) => {
			api.register_tool_source(['workspace'], () =>
				api.cwd ? [echo('workspace', api.cwd)] : [],
			);
		});

	const [tool] = extension_tools(runtime);
	expect(await tool.run({}, new AbortController().signal)).toEqual({
		text: live.cwd,
	});
	expect(extension_tools(offline)).toEqual([]);
});

test('hooks see both direct and scripted calls on dynamically registered tools', async () => {
	const workspace = extension_workspace();
	const runtime = start_extensions(workspace);
	const { user } = runtime;
	onTestFinished(() => user.found.dispose());
	await user.found.register((api) =>
		api.register_tools([
			{ ...echo('lookup'), codemode: 'also' },
			{ ...echo('details'), codemode: 'only' },
		]),
	);
	const seen: string[] = [];
	await user.found.register((api) => {
		api.on('tool_call', ({ name }) => {
			seen.push('before ' + name);
		});
		api.on('tool_result', ({ name }) => {
			seen.push('after ' + name);
		});
	});
	const ports = await create_workspace_tools(workspace.cwd);

	const calls: Parameters<typeof run_call>[0][] = [
		{
			type: 'toolCall',
			id: 'direct',
			name: 'lookup',
			arguments: {},
		},
		{
			type: 'toolCall',
			id: 'script',
			name: 'codemode',
			arguments: {
				code: 'return await tools.extensions.details({})',
			},
		},
	];

	for (const call of calls) {
		const { result } = await run_call(
			call,
			{
				messages: [],
				signal: new AbortController().signal,
				on_event() {},
				extra_tools: extension_tools(runtime),
				hooks: user.hooks,
			},
			() => {},
			ports,
		);

		expect(result.isError).toBe(false);
	}

	expect(seen).toEqual([
		'before lookup',
		'after lookup',
		'before codemode',
		'before details',
		'after details',
		'after codemode',
	]);
});

test('reports from separate extensions skip empty results and join in order', async () => {
	const runtime = start_extensions(live);

	for (const text of ['one', undefined, 'three'])
		await runtime.user.found.register((api) =>
			api.on(
				'files_changed',
				({ files }) => text && `${text} ${files.join(',')}`,
			),
		);

	const signal = new AbortController().signal;
	expect(await extension_report(runtime)(['x.ts'], signal)).toBe(
		'one x.ts\n\nthree x.ts',
	);
	expect(
		await extension_report(offline_extensions())(['x.ts'], signal),
	).toBeUndefined();
});

test('the offline picker has only host commands and no tools', () => {
	const runtime = offline_extensions();
	expect(session_commands(runtime)).toEqual(commands);
	expect(extension_tools(runtime)).toEqual([]);
});
