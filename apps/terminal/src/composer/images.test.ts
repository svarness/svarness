import { Settings } from '@svarness/app/settings/settings.svelte';
import { Conversation } from '@svarness/core';
import { expect, test } from 'vite-plus/test';
import { render_app } from '../test/app.ts';
import { frame_with } from '../test/frames.ts';
import { image_files, real_png } from '../test/image.ts';

// The two-colour PNG occupies two half-block cells in the test terminal.
const thumbnails = (frame: string) => frame.match(/[▀▄]{2}/g) ?? [];

test('Markdown preview follows the composer image setting, not the transcript setting', async () => {
	const settings = new Settings();
	settings.set('images_composer', 'off');
	const chat = new Conversation({ model: { async reply() {} } });
	const ui = await render_app(chat, { settings });
	await ui.mockInput.pasteBracketedText(
		'![Badge](https://example.org/badge)',
	);
	ui.mockInput.pressKey('p', { meta: true });
	await frame_with(ui, '[image: Badge]');
	settings.set('images_composer', 'on');
	await frame_with(ui, 'Load Badge from example.org');
});

test('attachment thumbnails leave the draft and preview controls visible', async () => {
	const { dir, write } = image_files();

	const files = ['a', 'b', 'c', 'd'].map((name) =>
		write(`${name}.png`, real_png()),
	);

	const chat = new Conversation({ model: { async reply() {} } });
	chat.restore([{ role: 'assistant', text: 'Ready' }]);
	const settings = new Settings();

	const ui = await render_app(chat, {
		width: 48,
		height: 18,
		cwd: dir,
		settings,
	});

	const keys = ui.mockInput;
	await keys.pasteBracketedText('see ' + files.join(' '));
	const label = '[Image #4] d.png • 1 KB';

	const draft = await ui.waitForFrame(
		(s) => s.includes(label) && thumbnails(s).length === 4,
	);

	expect(draft).toContain('see [Image #1]');
	keys.pressKey('p', { meta: true });
	const preview = await frame_with(ui, 'Preview: Main chat');
	expect(preview).toContain('4 images');
	expect(preview).toContain('close preview');
	expect(preview).toContain(label);
	settings.set('images_composer', 'off');
	await ui.waitForFrame(
		(s) => s.includes(label) && !thumbnails(s).length,
	);
	keys.pressEscape();
	keys.pressBackspace();
	await ui.waitForFrame(
		(s) => s.includes('c.png') && !s.includes('d.png'),
	);
	keys.pressEnter();

	const sent = await ui.waitForFrame(
		(s) =>
			s.includes('[Image #3] c.png') && thumbnails(s).length === 3,
	);

	expect(sent).not.toContain('d.png');
	expect(
		chat.messages.find((m) => m.role === 'user')?.images,
	).toHaveLength(3);
});

test('omitted attachments retain their labels without taking an image row', async () => {
	const chat = new Conversation({ model: { async reply() {} } });
	chat.restore([
		{
			role: 'user',
			text: 'see [Image #1] [Image #2]',
			images: [
				{
					name: 'gone.png',
					mime: 'image/png',
					data: '',
					bytes: 123,
					omitted: true,
				},
				{
					name: 'kept.png',
					mime: 'image/png',
					data: real_png().toString('base64'),
					bytes: real_png().length,
				},
			],
		},
	]);
	const settings = new Settings();
	const ui = await render_app(chat, { settings, height: 32 });

	const frame = await ui.waitForFrame(
		(s) => thumbnails(s).length === 1,
	);

	expect(frame).toMatch(/gone\.png.*\n.*\[Image #2\] kept\.png/);
	settings.set('images_transcript', 'off');
	const hidden = await ui.waitForFrame((s) => !thumbnails(s).length);
	expect(hidden).toContain('[Image #1] gone.png');
	expect(hidden).toContain('[Image #2] kept.png');
});
