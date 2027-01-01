import { loaded_skills } from '@svarness/core';
import { temp_folder, until } from '@svarness/domain/testing';
import { create_agent_source } from '@svarness/model';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { Settings } from '../settings/settings.svelte.ts';
import { open_test_session } from '../test/session.ts';
import { run_command } from './run.ts';

function project() {
	const home = temp_folder('skill-invocation-');
	const cwd = join(home, 'a&b');
	const dir = join(cwd, '.agents', 'skills', 'review');
	mkdirSync(dir, { recursive: true });
	const path = join(dir, 'SKILL.md');

	const save = (body: string) =>
		writeFileSync(
			path,
			`\uFEFF---\r\ndescription: Review changes.\r\ndisable-model-invocation: true\r\n---\r\n${body}\r\n`,
		);

	save('Check references/rules.md.');
	const requests: string[][] = [];

	const { chat, session, stores, close } = open_test_session({
		async reply({ messages, on_event }) {
			requests.push(messages.map((m) => m.text));
			on_event({ type: 'text', delta: 'Checked.' });
		},
	});

	onTestFinished(close);
	const { services } = session;
	services.agent_info = create_agent_source(
		cwd,
		() => true,
		home,
	).info;

	const invoke = async (text: string) => {
		const result = await run_command(
			text,
			chat,
			new Settings(),
			services,
			undefined,
			{ commands: [], run: () => undefined },
		);

		if (result.kind !== 'done')
			throw new Error('Expected a skill invocation.');
		result.after?.();
		await until(() => chat.phase === 'idle');
	};

	const history = () => {
		services.flush_session!();

		return stores.history.load(
			services.workspace,
			services.current_session(),
		)!;
	};

	return { chat, requests, invoke, dir, save, history };
}

test('manual skills send instructions but save only the command and receipt', async () => {
	const { history, requests, invoke, dir, save } = project();
	const command = '/skill:review inspect this\nand that';
	await invoke(command);
	const first = requests[0][0];
	expect(first).toContain('a&amp;b');
	expect(first).toContain(`References are relative to ${dir}.`);
	expect(first).to_end_with(
		'Check references/rules.md.\n</skill>\n\ninspect this\nand that',
	);
	expect(first).not.toContain('disable-model-invocation');
	const saved = history();
	expect(saved[0].text).toBe(command);
	expect(saved[0].skill).toBeUndefined();
	expect(loaded_skills(saved)).toEqual(['review']);
	save('Updated instructions.');
	await invoke('/skill:review');
	expect(requests[1][0]).toBe(first);
	expect(requests[1].at(-1)).to_end_with(
		'Updated instructions.\n</skill>',
	);
});

test('a missing, empty or path-like skill never sends a request', async () => {
	const { chat, requests, invoke, save } = project();
	await expect(invoke('/skill:')).rejects.toThrow('Usage');
	await expect(invoke('/skill:../review')).rejects.toThrow(
		'Unknown skill',
	);
	save('');
	await expect(invoke('/skill:review')).rejects.toThrow(
		'no instructions',
	);
	expect(requests).toEqual([]);
	expect(chat.messages).toEqual([]);
});
