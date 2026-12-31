import { open_test_session } from '@svarness/app/test/session';
import type { ChatModel } from '@svarness/domain';
import { temp_folder, until } from '@svarness/domain/testing';
import { create_agent_source } from '@svarness/model';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { render_app } from './test/app.ts';
import { click_on } from './transcript/test-transcript.ts';

async function replying(width = 96) {
	const sent: string[] = [];
	let release!: () => void;
	let step!: () => void;

	const model: ChatModel = {
		reply(input) {
			sent.push(input.messages.at(-1)!.text);
			input.on_event({ type: 'text', delta: `Reply ${sent.length}` });
			step = () => expect(input.steer?.()).toEqual([]);

			return new Promise<void>((resolve, reject) => {
				release = resolve;
				input.signal.addEventListener('abort', () =>
					reject(input.signal.reason),
				);
			});
		},
	};

	const { chat, session, close } = open_test_session(model);
	onTestFinished(close);

	const ui = await render_app(chat, {
		width,
		services: session.services,
	});

	const keys = ui.mockInput;
	await keys.typeText('first');
	keys.pressEnter({ ctrl: true });
	await ui.waitForFrame((s) => s.includes('Reply 1'));

	async function queue(text: string) {
		await keys.typeText(text);
		keys.pressEnter();

		return ui.waitForFrame((s) => s.includes(`${text} ×`));
	}

	return {
		ui,
		keys,
		services: session.services,
		sent,
		queue,
		release: () => release(),
		step: () => step(),
	};
}

test('click and ↑ edit queued messages in place; × removes one before delivery', async () => {
	const { ui, keys, sent, release, queue } = await replying();
	await queue('second');
	await queue('third');
	const frame = await queue('fourth');
	expect(frame).toContain('Queued: 3');
	expect(frame).toContain('Ctrl+Enter now');
	await click_on(ui, frame, 'third');
	await ui.waitForFrame((s) => !s.includes('third ×'));
	await queue(' edited');

	await queue('fifth');
	keys.pressArrow('up');
	await ui.waitForFrame((s) => !s.includes('fifth ×'));
	const edited = await queue(' updated');
	expect(edited).toMatch(
		/1\. second.*2\. third edited.*3\. fourth.*4\. fifth updated/s,
	);
	await click_on(ui, edited, '×');
	await ui.waitForFrame((s) => !s.includes('second ×'));

	for (const count of [2, 3, 4]) {
		release();
		await until(() => sent.length === count);
	}

	release();
	await ui.waitForFrame((s) => s.includes('Ask a question'));
	expect(sent).toEqual([
		'first',
		'third edited',
		'fourth',
		'fifth updated',
	]);
});

test('Enter waits through tool steps; Ctrl+Enter with no draft interrupts and sends everything together', async () => {
	const { ui, keys, sent, queue, step, release } = await replying();
	await queue('check tests');
	step();
	await queue('only the failing ones');
	expect(sent).toEqual(['first']);
	keys.pressEnter({ ctrl: true });
	const frame = await ui.waitForFrame((s) => s.includes('Reply 2'));
	expect(frame).not.toContain('Stopped.');
	release();
	await ui.waitForFrame((s) => s.includes('Ask a question'));
	expect(sent).toEqual([
		'first',
		'check tests\n\nonly the failing ones',
	]);
});

test.each([{ ctrl: true }, { meta: true }])(
	'send now %o includes the correction after waiting messages',
	async (modifier) => {
		const { keys, sent, queue, release } = await replying();
		await queue('wrong file');
		await keys.typeText('use index.ts');
		keys.pressEnter(modifier);
		await until(() => sent.length === 2);
		expect(sent[1]).toBe('wrong file\n\nuse index.ts');
		release();
	},
);

test('Send now on a narrow terminal leaves unsent text alone', async () => {
	const { ui, keys, sent, queue, release } = await replying(40);
	await queue('wrong file');
	await keys.typeText('unfinished');

	const frame = await ui.waitForFrame((s) =>
		s.includes('unfinished'),
	);

	await click_on(ui, frame, '[Send now]');
	const next = await ui.waitForFrame((s) => s.includes('Reply 2'));
	expect(next).toContain('unfinished');
	expect(sent).toEqual(['first', 'wrong file']);
	release();
});

test.each([48, 120])(
	'Tab completes manual skills and Enter queues them at %i columns',
	async (width) => {
		const { ui, keys, services, sent, release } =
			await replying(width);

		const root = temp_folder('svarness-skills-');
		const dir = join(root, '.agents', 'skills', 'audit');
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, 'SKILL.md'),
			`---
name: audit
description: Review changes
disable-model-invocation: true
---
Read the diff and report risks.`,
		);

		const info = vi.fn(
			create_agent_source(root, () => true, join(root, 'home')).info,
		);

		services.agent_info = info;

		await keys.typeText('/skill:');
		await ui.waitForFrame((s) =>
			s.includes('› /skill:audit  Review changes'),
		);
		await keys.typeText('au');
		keys.pressTab();
		await keys.typeText('src');
		await ui.waitForFrame((s) => s.includes('/skill:audit src'));
		expect(info).toHaveBeenCalledTimes(1);
		keys.pressEnter();
		await ui.waitForFrame((s) => s.includes('/skill:audit src ×'));
		await keys.typeText('/skill:audit');
		await ui.waitForFrame((s) => s.includes('› /skill:audit'));
		expect(info).toHaveBeenCalledTimes(2);
		keys.pressEscape();
		await ui.waitForFrame((s) => !s.includes('› /skill:audit'));
		keys.pressEnter();
		await ui.waitForFrame((s) => s.includes('/skill:audit ×'));
		expect(sent).toEqual(['first']);
		release();
		await until(() => sent.length === 2);
		expect(sent[1]).toMatch(/<\/skill>\n\nsrc$/);
		release();
		await until(() => sent.length === 3);
		expect(sent[2]).toMatch(/<\/skill>$/);
		release();
	},
);

test('/fork waits for the active reply without sending a second request', async () => {
	const { ui, services, sent, queue, release } = await replying();
	const parent = services.current_session();
	await queue('/fork');
	expect(services.current_session()).toBe(parent);
	release();

	const frame = await ui.waitForFrame((s) =>
		s.includes('Switched to a fork'),
	);

	expect(frame).toContain('Reply 1');
	expect(services.current_session()).not.toBe(parent);
	expect(sent).toEqual(['first']);
});

test('a queued command holds later messages until its panel closes', async () => {
	const { ui, keys, sent, release, queue } = await replying();
	await keys.typeText('/rewind');
	await ui.waitForFrame((s) => s.includes('after the reply'));
	keys.pressEnter();
	await ui.waitForFrame((s) => s.includes('/rewind ×'));
	await queue('next');
	release();
	await ui.waitForFrame((s) =>
		s.includes('Rewind conversation + files'),
	);
	expect(sent).toEqual(['first']);
	keys.pressEscape();
	await until(() => sent.length === 2);
	expect(sent).toEqual(['first', 'next']);
	release();
});

test('Esc stops the reply and the queue goes out', async () => {
	const { ui, keys, sent, release, queue } = await replying();
	await queue('next');
	keys.pressEscape();
	await ui.waitForFrame(
		(s) => s.includes('Stopped.') && s.includes('Reply 2'),
	);
	expect(sent).toEqual(['first', 'next']);
	release();
});

test('mid-turn, safe commands run at once and conversation commands wait in the queue', async () => {
	const { ui, keys, services, release } = await replying();
	const original = services.current_session();

	await keys.typeText('/ne');
	await ui.waitForFrame((s) =>
		s.includes(
			'/new  Start a fresh workspace session (after the reply)',
		),
	);
	keys.pressEnter();
	await ui.waitForFrame((s) => s.includes('/new ×'));
	await keys.typeText('/name First draft');
	keys.pressEnter();
	await ui.waitForFrame((s) =>
		s.includes('Session named: First draft'),
	);
	await keys.typeText('/widgets');
	keys.pressEnter();
	await ui.waitForFrame((s) => s.includes('No live widgets.'));
	expect(services.current_session()).toBe(original);
	expect(services.session_title()?.title).toBe('First draft');
	release();
	await ui.waitForFrame((s) =>
		s.includes('Started a new workspace session.'),
	);
	expect(services.current_session()).not.toBe(original);
	expect(services.session_title()).toBeUndefined();
});
