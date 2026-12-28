import { scripted_assistant_message } from '@svarness/ai/testing';
import { Questions } from '@svarness/app/questions';
import { test_stores } from '@svarness/app/test/stores';
import { Conversation } from '@svarness/core';
import type { HookedCall } from '@svarness/domain';
import { bind_model } from '@svarness/model';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vite-plus/test';
import {
	documented_extension,
	extension_workspace,
} from '../../test/extensions.ts';
import { extension_ports } from '../index.ts';
import { load_user_extensions } from './index.ts';

async function example(file: string) {
	const workspace = extension_workspace();
	const questions = new Questions();

	const slot = load_user_extensions({
		...workspace,
		questions,
		extension_files: [documented_extension(workspace.cwd, file)],
	});

	onTestFinished(() => slot.found.dispose());
	await slot.ready;
	expect(slot.found.failed).toEqual([]);
	const asked: string[] = [];
	let answer = 'No';
	onTestFinished(
		questions.listen(() => {
			const ask = questions.pending;

			if (!ask) return;
			asked.push(ask.items[0].question);
			questions.answer(ask.id, {
				kind: 'answered',
				picked: [answer],
			});
		}),
	);

	return {
		cwd: workspace.cwd,
		ports: extension_ports({ user: slot, questions }),
		asked,
		approve: () => (answer = 'Yes'),
		before: (name: string, input: HookedCall['input']) =>
			slot.hooks.before!(
				{ name, input },
				new AbortController().signal,
			),
	};
}

test('the trivia example splits streamed text before display and restore', async () => {
	const { ports } = await example('trivia.ts');

	const prompt =
		'Give me a trivia pair as Q: question then A: answer on a new line.';

	const during: string[] = [];
	let chunks = ['Q: Capital of Peru?\nA', ': Lima'];

	const chat = new Conversation({
		...ports,
		model: bind_model(async (_, _signal, write) => {
			for (const chunk of chunks) {
				write?.(chunk);
				during.push(chat.messages.at(-1)!.text);
			}

			return scripted_assistant_message(chunks.join(''));
		}),
	});

	onTestFinished(() => chat.dispose());
	await chat.send(prompt);
	expect(during).toEqual(['', '']);
	const visible = () => chat.messages.map((message) => message.text);
	expect(visible()).toEqual(['Capital of Peru?', 'Lima']);
	const { history } = test_stores();
	history.save('w', 's', chat.messages);
	chat.restore(history.load('w', 's')!);
	expect(visible()).toEqual(['Capital of Peru?', 'Lima']);

	chunks = ['No pair.'];
	await chat.send(prompt);
	expect(visible().slice(-2)).toEqual([prompt, 'No pair.']);
});

test('file approval is per call, including one prompt for a batch', async () => {
	const { before, approve, asked } = await example(
		'confirm-edits.ts',
	);

	expect(await before('read', { path: 'a' })).toBeUndefined();
	expect(
		await before('write_file', { path: 'a', contents: 'x' }),
	).toContain('declined');
	approve();
	expect(
		await before('edit_file', {
			path: 'a',
			edits: [{ old_text: 'x', new_text: 'y' }],
		}),
	).toBeUndefined();
	expect(asked).toHaveLength(2);
});

test('outside writes include new paths beneath a linked directory', async () => {
	const { cwd, before, asked } = await example('confirm-outside.ts');
	const outside = extension_workspace().cwd;
	symlinkSync(outside, join(cwd, 'linked'), 'dir');

	const write = (path: string) =>
		before('write_file', { path, contents: 'x' });

	expect(await write('new/file')).toBeUndefined();
	expect(await write('linked/new/file')).toContain('declined');
	expect(await write(join(outside, 'file'))).toContain('declined');
	expect(asked).toHaveLength(2);
});

test('the env example checks filenames without opening them', async () => {
	const { before } = await example('protect-env.ts');

	for (const name of ['read', 'edit_file', 'write_file']) {
		expect(await before(name, { path: '.env' })).toContain('nopeek');
		expect(await before(name, { path: 'app/.env.local' })).toContain(
			'nopeek',
		);
		expect(
			await before(name, { path: '.environment' }),
		).toBeUndefined();
	}
});

test('the timeout example asks the model to resubmit instead of changing the command', async () => {
	const { before } = await example('require-timeout.ts');
	const command = 'pnpm test';
	expect(await before('run_command', { command })).toContain(
		'timeout_seconds',
	);
	expect(
		await before('run_command', { command, timeout_seconds: 601 }),
	).toContain('600');
	expect(
		await before('run_command', { command, timeout_seconds: 600 }),
	).toBeUndefined();
});

test('review only leaves read and list available', async () => {
	const { before } = await example('read-only-tools.ts');

	for (const name of ['edit_file', 'write_file', 'run_command'])
		expect(await before(name, {})).toContain('Review only');

	for (const name of ['read', 'list'])
		expect(await before(name, { path: '.' })).toBeUndefined();
});
