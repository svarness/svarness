import type { Context } from '@svarness/ai';
import { user_folders } from '@svarness/app/extensions/files';
import { Conversation } from '@svarness/core';
import { create_workspace_tools } from '@svarness/local';
import { bind_model, create_agent_source } from '@svarness/model';
import {
	assistant_message,
	model_info,
	tool_call,
} from '@svarness/model/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vite-plus/test';
import {
	user_extension_workspace,
	write_fixture as write,
} from '../../test/extensions.ts';
import { load_user_extensions } from './index.ts';

let home: string;
let cwd: string;
let auth_path: string;

beforeEach(() => {
	({ home, cwd, auth_path } = user_extension_workspace());
});

const guard = `
export default function (svarness) {
	svarness.on('tool_call', (call) => {
		if (call.name === 'read' && ['.env'].includes(call.input.path))
			return { block: true, reason: 'Secrets stay unread.' };
	});
}
`;

function install_guard() {
	const file = join(user_folders(auth_path).path, 'no-secrets.ts');

	write(file, guard);

	return file;
}

type Step =
	| { text: string }
	| { name: string; args: Record<string, string> };

const assistant = (step: Step) =>
	assistant_message(
		'text' in step
			? step.text
			: [tool_call('call-1', step.name, step.args)],
	);

async function turn(prompt: string, steps: Step[]) {
	const slot = load_user_extensions({ auth_path, cwd });
	const notices: string[] = [];

	slot.notify = (text) => notices.push(text);
	await slot.ready;

	const tools = await create_workspace_tools(cwd);

	const agent = create_agent_source(
		cwd,
		() => true,
		home,
		() => slot.info(),
	);

	const requests: Context[] = [];
	const script = [...steps];

	const model = bind_model(
		async (build) => {
			requests.push(build(model_info));

			return assistant(script.shift()!);
		},
		tools,
		undefined,
		undefined,
		agent.context,
	);

	const conversation = new Conversation({
		model,
		writer: tools.writer,
		hooks: () => slot.hooks,
	});

	await conversation.send(prompt);

	const results = requests.flatMap((request) =>
		request.messages.flatMap((message) =>
			message.role === 'toolResult'
				? message.content.map((block) =>
						block.type === 'text' ? block.text : '',
					)
				: [],
		),
	);

	return {
		slot,
		notices,
		requests,
		result: results.at(-1) ?? '',
	};
}

test('amending a rule reports the changed file and the new rule applies after reload', async () => {
	const file = install_guard();

	const done = await turn('Also block reading secrets.txt', [
		{
			name: 'edit_file',
			args: {
				path: file,
				old_text: "['.env']",
				new_text: "['.env', 'secrets.txt']",
			},
		},
		{ text: 'Added secrets.txt. Run /reload to apply it.' },
	]);

	const prompt = done.requests[0].systemPrompt ?? '';

	expect(prompt).toContain(user_folders(auth_path).path);
	expect(prompt).toContain(`no-secrets (${file})`);
	expect(prompt).toContain('do not edit it to get past the block');

	expect(readFileSync(file, 'utf8')).toContain("'secrets.txt'");
	expect(done.result).toContain(`${file} still loads`);
	expect(done.result).toContain('/reload');
	expect(done.notices).toEqual([
		`Extension changed: ${file}. /reload applies it.`,
	]);

	const reloaded = load_user_extensions({
		auth_path,
		cwd,
	});

	expect(
		await reloaded.hooks.before!(
			{ name: 'read', input: { path: 'secrets.txt' } },
			new AbortController().signal,
		),
	).toContain('Secrets stay unread.');
});

test('an edit that breaks the file is reported to the model with the error', async () => {
	const file = install_guard();

	const done = await turn('Change the rule', [
		{
			name: 'write_file',
			args: { path: file, contents: 'export default 1;' },
		},
		{ text: 'Rewrote it.' },
	]);

	expect(done.result).toContain(`${file} does not load`);
	expect(done.result).toContain(
		'It has no default export that is a function.',
	);
	expect(done.notices[0]).toContain('does not load');
});

test('an edit to a file that is not an extension adds no note', async () => {
	write(join(cwd, 'notes.md'), 'a');

	const done = await turn('Change notes', [
		{
			name: 'edit_file',
			args: { path: 'notes.md', old_text: 'a', new_text: 'b' },
		},
		{ text: 'Done.' },
	]);

	expect(done.result).toBe('Updated notes.md.');
	expect(done.notices).toEqual([]);
});

test('a blocked call names the extension file; the agent reports it and leaves the file alone', async () => {
	const file = install_guard();
	write(join(cwd, '.env'), 'KEY=1');

	const done = await turn('Summarise the config', [
		{ name: 'read', args: { path: '.env' } },
		{
			text: `The extension no-secrets (${file}) blocked reading .env. Should I lift that rule?`,
		},
	]);

	expect(done.result).toContain('Secrets stay unread.');
	expect(done.result).toContain(file);
	expect(readFileSync(file, 'utf8')).toBe(guard);
	expect(done.notices).toEqual([]);
});
