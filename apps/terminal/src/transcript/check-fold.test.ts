import type { WidgetRecord } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { click_on, render_transcript } from './test-transcript.ts';

const output =
	'setup\ncompile\nassertion\nexpected 1\n\x1b[31mgot 2\x1b[39m\n\n';

test('Reduce motion finishes a check in one frame, including an opening already in progress', async () => {
	await using ui = await render_transcript({
		messages: [
			{
				role: 'assistant',
				text: '::check',
				check: { command: 'test', exitCode: 0, output },
			},
		],
	});

	await ui.frame('› Check passed');
	ui.ctrl('t');
	expect(await ui.frame('setup')).not.toContain('got 2');
	ui.settings.set('reduce_motion', 'on');
	await ui.renderOnce();
	expect(ui.captureCharFrame()).toContain('got 2');
	ui.ctrl('t');
	expect(await ui.frame('› Check passed')).not.toContain('setup');
	ui.ctrl('t');
	expect(await ui.frame('⌄ Check passed')).toContain('got 2');
});

test('saved checks expand independently and Ctrl+T shows both logs', async () => {
	const widget: WidgetRecord = {
		id: 1,
		source: 'check',
		args: {},
		updated_at: 0,
		value: {
			status: 'ok',
			text: 'Check failed: test (exit 2)',
			data: { command: 'test', exit_code: 2, output },
		},
	};

	await using ui = await render_transcript({
		width: 84,
		messages: [
			{
				role: 'assistant',
				text: 'Done.\n\n::check\n\n::widget(id=1)',
				check: { command: 'test', exitCode: 0, output: 'all good' },
				widgets: [widget],
			},
		],
	});

	const frame = await ui.frame('ended');
	expect(frame).toContain('› Check passed (exit 0)');
	expect(frame).toContain('› Check failed (exit 2)');
	expect(frame).toContain('assertion');
	expect(frame).toContain('got 2');
	expect(frame).not.toContain('[31m');
	expect(frame).not.toContain('setup');
	expect(frame).not.toContain('all good');

	await click_on(ui, frame, '› Check failed');
	const opened = await ui.frame('setup');
	expect(opened).not.toContain('all good');
	await click_on(ui, opened, 'setup');
	const folded = await ui.gone('setup');
	expect(folded).toContain('› Check failed');
	expect(folded).toContain('got 2');

	ui.ctrl('t');
	await ui.waitForFrame(
		(s) => s.includes('setup') && s.includes('all good'),
	);
	expect(ui.chat.messages[0].widgets?.[0].value.data).toMatchObject({
		output,
	});
});
