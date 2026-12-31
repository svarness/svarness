import { Conversation } from '@svarness/core';
import { expect, test } from 'vite-plus/test';
import { click_on, render_transcript } from './test-transcript.ts';

test('typing and pasting after transcript clicks resume at the draft caret', async () => {
	await using ui = await render_transcript({
		width: 84,
		messages: [
			{
				role: 'assistant',
				text: 'Done.',
				thinking: { text: 'Review notes', started_at: 0, ms: 1000 },
			},
		],
	});

	const keys = ui.mockInput;
	await keys.typeText('Try !');
	keys.pressArrow('left');
	ui.ctrl('t');
	await click_on(ui, await ui.frame('⌄ Thought for'), 'Thought for');
	await ui.frame('› Thought for');

	keys.pressArrow('left');
	await keys.typeText('Écho');
	await ui.renderOnce();
	expect(ui.captureCharFrame()).toContain('Try Écho!');

	await click_on(ui, ui.captureCharFrame(), 'Thought for');
	await keys.pasteBracketedText(' again');
	await ui.renderOnce();
	expect(ui.captureCharFrame()).toContain('Try Écho again!');
});

test('thinking stays between tools during streaming and after restore', async () => {
	const tools = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();

	const chat = new Conversation({
		model: {
			async reply({ on_event }) {
				on_event({
					type: 'thinking',
					delta: 'Plan.\nFind config.',
				});
				await tools.promise;
				on_event({
					type: 'tool_start',
					call_id: '1',
					name: 'read',
				});
				on_event({
					type: 'read',
					path: 'config.ts',
					failed: false,
				});
				on_event({ type: 'thinking', delta: 'Check.\nRun tests.' });
				on_event({
					type: 'tool_start',
					call_id: '2',
					name: 'test_suite',
				});
				on_event({
					type: 'tool_end',
					name: 'test_suite',
					call_id: '2',
					started_at: 2,
					ended_at: 9,
					is_error: false,
					result_bytes: 0,
					detail: { arguments: '{}', output: '', expandable: true },
				});
				on_event({ type: 'thinking', delta: 'Summarise.' });
				await finish.promise;
				on_event({ type: 'text', delta: 'Finished.' });
			},
		},
	});

	await using ui = await render_transcript({ chat, width: 84 });
	const sent = chat.send('Check config');

	const order =
		/Find config\..*Read config\.ts.*Run tests\..*test_suite.*Summarise\./s;

	try {
		const first = await ui.frame('Thinking…');
		expect(first).not.toContain('Find config.');
		tools.resolve();
		const live = await ui.frame('test_suite');
		expect(live).not.toMatch(
			/Thought for|Find config|Run tests|Summarise/,
		);
		expect(live.match(/Thinking…/g)).toHaveLength(1);
		ui.ctrl('t');
		const history = await ui.frame('Summarise.');
		expect(history).toMatch(order);
		expect(history.match(/Thought for/g)).toHaveLength(2);
		expect(history.match(/Summarise\./g)).toHaveLength(1);
	} finally {
		tools.resolve();
		finish.resolve();
		await sent;
	}

	chat.restore(chat.messages);
	const frame = await ui.frame('Finished.');
	expect(frame).toMatch(order);
	expect(frame.match(/Thought for/g)).toHaveLength(3);
	expect(frame).not.toContain('::thinking');
});

test('clicking a history header toggles reasoning without selecting text', async () => {
	await using ui = await render_transcript({
		messages: [
			{
				role: 'assistant',
				text: 'Done',
				thinking: {
					text: 'Read the file.\nCheck the result.',
					started_at: 0,
					ms: 1000,
				},
			},
		],
	});

	expect(await ui.frame('Done')).not.toContain('Thought for');
	ui.ctrl('t');
	const lines = (await ui.frame('⌄ Thought for')).split('\n');

	const row = lines.findIndex((line) =>
		line.includes('⌄ Thought for'),
	);

	const x = lines[row].indexOf('Thought');
	await ui.mockMouse.doubleClick(x, row);
	expect(ui.renderer.hasSelection).toBe(false);
	await ui.mockMouse.click(x, row);
	expect(await ui.frame('› Thought for')).toContain(
		'Check the result.',
	);
	expect(ui.renderer.hasSelection).toBe(false);
});
