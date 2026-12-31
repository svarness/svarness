import { Settings } from '@svarness/app/settings/settings.svelte';
import { Conversation } from '@svarness/core';
import { until } from '@svarness/domain/testing';
import { expect, test } from 'vite-plus/test';
import { render_app } from './test/app.ts';

async function rows_above_composer(height: number) {
	const chat = new Conversation({
		model: {
			async reply({ on_event }) {
				on_event({
					type: 'text',
					delta: Array.from(
						{ length: 80 },
						(_, i) => `line ${i}`,
					).join('\n\n'),
				});
			},
		},
	});

	const ui = await render_app(chat, {
		height,
		settings: new Settings(),
	});

	await ui.mockInput.typeText('hi');
	ui.mockInput.pressEnter();
	await until(() => chat.messages.length === 2);
	await ui.renderOnce();
	const lines = ui.captureCharFrame().split('\n');
	const top = lines.findIndex((line) => line.includes('╭'));

	return { above: lines[top - 1], top };
}

test('one empty row sits above the composer at a normal height', async () => {
	const { above, top } = await rows_above_composer(30);

	expect(top).toBeGreaterThan(0);
	expect(above.trim()).toBe('');
});

test('the gap is dropped on a short terminal', async () => {
	const { above, top } = await rows_above_composer(20);

	expect(top).toBeGreaterThan(0);
	expect(above.trim()).not.toBe('');
});
