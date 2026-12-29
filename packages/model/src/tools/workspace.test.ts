import type { ToolCall } from '@svarness/ai';
import { ToolFailure } from '@svarness/core';
import type { WorkspaceTools } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { tool_call, tool_reply } from '../test/tool-reply.ts';
import { run_change_call } from './change.ts';
import { run_tool, workspace_tools } from './workspace.ts';

const codemode = (code: string) =>
	tool_call('c1', 'codemode', { code });

const tools = (run: WorkspaceTools['codemode']): WorkspaceTools => ({
	read: async () => '',
	list: async () => '',
	codemode: run,
});

const text_of = (result: Awaited<ReturnType<typeof run_tool>>) =>
	result.content.map((c) => ('text' in c ? c.text : '')).join('');

const signal = new AbortController().signal;

test('a codemode failure written for the model reaches the model', async () => {
	const result = await run_tool(
		tools(async () => {
			throw new ToolFailure('Codemode runtime: missing file');
		}),
		codemode('await tools.workspace.read({path:"a"})'),
		signal,
	);

	expect(result.isError).toBe(true);
	expect(text_of(result)).toBe('Codemode runtime: missing file');
});

test('any other codemode exception stays hidden from the model', async () => {
	const result = await run_tool(
		tools(async () => {
			throw new Error('/home/user/.env stack trace');
		}),
		codemode('return 1'),
		signal,
	);

	expect(result.isError).toBe(true);
	expect(text_of(result)).toBe('Codemode failed. Check the snippet.');
});

test('the codemode description says what list returns and notes side effects', () => {
	const tool = workspace_tools().find((t) => t.name === 'codemode');

	// Script list returns a page with its truncation flag, so the text form is
	// only the fallback.
	expect(tool?.description).toContain(
		'{entries:[{name,directory}],truncated}',
	);
	expect(tool?.description).toContain('side effects');
});

test('codemode advertises shell.run only when the script can call it', async () => {
	for (const enabled of [false, true]) {
		const { requests, results } = await tool_reply('Done.', {
			calls: [codemode('return ALL_TOOLS.map(t => t.name)')],
			tools: tools(async (_, _signal, extra) =>
				JSON.stringify(extra?.map((tool) => tool.script_path)),
			),
			on_command: enabled
				? async () => ({ text: '', is_error: false })
				: undefined,
		});

		const script = requests[0].tools?.find(
			(t) => t.name === 'codemode',
		);

		expect(script?.description.includes('tools.shell.run')).toBe(
			enabled,
		);
		expect(results[0][1].includes('shell.run')).toBe(enabled);
	}
});

const file_call = (name: string, path: string) =>
	tool_call('f1', name, { path });

const failing = (error: Error): WorkspaceTools => ({
	read: async () => {
		throw error;
	},
	list: async () => {
		throw error;
	},
	codemode: async () => '',
});

test('file tools pass paging parameters and return the whole page', async () => {
	const path = 'a/'.repeat(2100) + 'file';
	const page = 'x'.repeat(32_768);

	const files: WorkspaceTools = {
		...tools(async () => ''),
		async read(file, _, options) {
			expect(file).toBe(path);
			expect(options).toEqual({ offset: 4, limit: 2 });

			return page;
		},
		async list(dir, _, options) {
			return `${dir}: ${options?.limit}`;
		},
	};

	const read = tool_call('f1', 'read', { path, offset: 4, limit: 2 });
	const list = tool_call('f1', 'list', { limit: 50 });

	expect(text_of(await run_tool(files, read, signal))).toBe(page);
	expect(text_of(await run_tool(files, list, signal))).toBe('.: 50');

	const invalid: ToolCall[] = [
		{ ...read, arguments: { path, offset: 1.5 } },
		{ ...list, arguments: { offset: 2 } },
		{ ...list, arguments: { limit: -1 } },
	];

	for (const call of invalid)
		expect((await run_tool(files, call, signal)).isError).toBe(true);
});

test('a script list captures entries and truncation from one scan while the model keeps text', async () => {
	const text =
		'a.txt\n\n[Entry limit 1 reached. Use limit=2 for more.]';

	const entries = [{ name: 'a.txt', directory: false }];

	const calls: unknown[] = [];

	const files: WorkspaceTools = {
		...tools(async () => ''),
		async read() {
			throw new Error('read must not run');
		},
		async list() {
			return text;
		},
		async listing(dir, _, options) {
			calls.push([dir, options]);

			return { text, entries, truncated: true };
		},
	};

	const call = tool_call('f1', 'list', { path: 'src', limit: 1 });
	const captured: unknown[] = [];

	const result = await run_tool(
		files,
		call,
		signal,
		undefined,
		undefined,
		(data) => captured.push(data),
	);

	expect(calls).toEqual([['src', { limit: 1 }]]);
	expect(captured).toEqual([{ entries, truncated: true }]);
	expect(text_of(result)).toBe(text);

	captured.length = 0;
	expect(text_of(await run_tool(files, call, signal))).toBe(text);
	expect(captured).toEqual([]);
	expect(calls).toEqual([['src', { limit: 1 }]]);

	// A workspace without the port, such as the sandbox, keeps its text.
	const plain: WorkspaceTools = {
		...tools(async () => ''),
		async list() {
			return 'only text';
		},
	};

	const kept: unknown[] = [];

	expect(
		text_of(
			await run_tool(
				plain,
				call,
				signal,
				undefined,
				undefined,
				(data) => kept.push(data),
			),
		),
	).toBe('only text');
	expect(kept).toEqual([]);
});

test('read returns an image block when the file signature matches', async () => {
	const bytes = Buffer.from('GIF89a\0\0');
	const data = bytes.toString('base64');

	const result = await run_tool(
		{
			...failing(new Error('not text')),
			async read_image(_, __, detect) {
				const mime = detect(bytes);

				if (mime) return { mime, data };
			},
		},
		file_call('read', 'picture'),
		signal,
	);

	expect(result.content).toContainEqual({
		type: 'image',
		mimeType: 'image/gif',
		data,
	});
});

test('write_file passes complete paths and UTF-8 contents to the writer', async () => {
	const path = 'folder/'.repeat(600) + 'file';
	const contents = 'é\0'.repeat(100_000);

	const result = await run_change_call(
		tool_call('f1', 'write_file', { path, contents }),
		async (request) => {
			expect(request).toEqual({ path, contents });

			return { text: 'Saved.', is_error: false };
		},
	);

	expect(result.isError).toBe(false);
});

test('a read or list ToolFailure reaches the model', async () => {
	for (const name of ['read', 'list']) {
		const result = await run_tool(
			failing(new ToolFailure('Not found: a.txt. Use list.')),
			file_call(name, 'a.txt'),
			signal,
		);

		expect(result.isError).toBe(true);
		expect(text_of(result)).toBe('Not found: a.txt. Use list.');
	}
});

test('any other read or list exception stays hidden from the model', async () => {
	for (const name of ['read', 'list']) {
		const result = await run_tool(
			failing(
				new Error('EACCES /home/user/.ssh/id_rsa, stack trace'),
			),
			file_call(name, 'a.txt'),
			signal,
		);

		expect(result.isError).toBe(true);
		expect(text_of(result)).toBe(`${name} failed. Check the path.`);
	}
});
