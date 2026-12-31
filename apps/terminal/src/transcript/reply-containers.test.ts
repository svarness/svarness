import { Conversation } from '@svarness/core';
import { expect, test } from 'vite-plus/test';
import { render_transcript } from './test-transcript.ts';

test('a two-colon chart becomes a chart only when its closing line arrives', async () => {
	const close = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();

	const chat = new Conversation({
		model: {
			async reply({ on_event }) {
				on_event({
					type: 'text',
					delta: '::chart(title="Test files")\n- Core: 42\n::',
				});
				await close.promise;
				on_event({ type: 'text', delta: ':\nAfter the chart.' });
				await finish.promise;
			},
		},
	});

	await using ui = await render_transcript({ chat, width: 84 });
	const sent = chat.send('Show coverage');

	try {
		const pending = await ui.frame('Core: 42');
		expect(pending).not.toContain('⚠');
		expect(pending).not.toContain('Test files');
		close.resolve();
		const frame = await ui.frame('After the chart.');
		expect(frame).toContain('Test files');
		expect(frame).toMatch(/Core +█+ +42/);
		expect(frame).not.toContain(':::');
	} finally {
		close.resolve();
		finish.resolve();
		await sent;
	}
});
