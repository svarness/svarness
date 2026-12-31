import { Conversation } from '@svarness/core';
import { expect, test, vi } from 'vite-plus/test';
import { offline_extensions } from '../extensions/index.ts';
import { render_app } from '../test/app.ts';
import { click_on } from './test-transcript.ts';

test('mounted reply actions receive a reply snapshot and live context', async () => {
	const extensions = offline_extensions();
	const run = vi.fn();

	await extensions.user.found.register((api) => {
		api.register_reply_action({
			label: 'Inspect',
			visible: (reply) => !!reply.parts?.length,
			run(reply, ctx) {
				run(reply, ctx);
				ctx.ui.side_view?.({
					title: 'Reply details',
					render: () => ({
						type: 'text',
						content: 'Selected: ' + reply.text,
					}),
				});
			},
		});
	});

	const chat = new Conversation({ model: { async reply() {} } });
	chat.restore([
		{ role: 'assistant', text: 'Plain text' },
		{
			role: 'assistant',
			text: 'older reply',
			views: [{ name: 'Older', data: { type: 'text', text: 'x' } }],
		},
		{
			role: 'assistant',
			text: 'newer reply',
			views: [{ name: 'Newer', data: { type: 'text', text: 'y' } }],
		},
	]);

	const ui = await render_app(chat, { extensions, width: 80 });

	const frame = await ui.waitForFrame((text) =>
		text.includes('Inspect'),
	);

	expect((frame.match(/Inspect/g) ?? []).length).toBe(2);
	await click_on(ui, frame, 'Inspect');
	await ui.waitForFrame(
		(text) =>
			text.includes('Reply details') &&
			text.includes('Selected: older reply'),
	);

	const [reply, ctx] = run.mock.calls[0];
	expect(reply).toEqual({
		text: 'older reply\n\n_View "Older" (data recorded)_',
		parts: [
			{ type: 'markdown', content: 'older reply' },
			{
				type: 'view',
				name: 'Older',
				data: { type: 'text', text: 'x' },
			},
		],
	});
	expect(ctx.signal.aborted).toBe(false);
});

test('does not render reply actions for a streaming reply', async () => {
	const extensions = offline_extensions();
	await extensions.user.found.register((api) => {
		api.register_reply_action({
			label: 'Inspect',
			run() {},
		});
	});

	const chat = new Conversation({ model: { async reply() {} } });
	chat.restore([{ role: 'assistant', text: 'streaming reply' }]);
	chat.phase = 'replying';

	const ui = await render_app(chat, { extensions, width: 80 });

	const frame = await ui.waitForFrame((text) =>
		text.includes('streaming reply'),
	);

	expect(frame).not.toContain('Inspect');
});
