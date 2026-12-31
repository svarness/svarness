import { Settings } from '@svarness/app/settings/settings.svelte';
import { test_services } from '@svarness/app/test/services';
import { Conversation } from '@svarness/core';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { offline_extensions } from '../extensions/index.ts';
import { render_app } from '../test/app.ts';
import { real_png } from '../test/image.ts';
import { click_on } from './test-transcript.ts';

const data = real_png().toString('base64');
const badge = 'https://img.example.org/badge';
const destination = 'https://example.org/build';
const model = { async reply() {} };

test('Markdown loads a linked SVG badge on demand and keeps its link', async () => {
	const request = vi
		.spyOn(globalThis, 'fetch')
		.mockImplementation(
			async () =>
				new Response(
					'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="64" height="16"><rect width="64" height="16" fill="red"/></svg>',
				),
		);

	onTestFinished(() => request.mockRestore());
	const open_url = vi.fn(async () => true);
	const chat = new Conversation({ model });
	chat.restore([
		{
			role: 'assistant',
			text: `Before\n\n[![Build](${badge})](${destination})\n\nAfter`,
		},
	]);
	const settings = new Settings();

	const ui = await render_app(chat, {
		width: 84,
		settings,
		services: test_services({ open_url }),
	});

	const load = 'Load Build from img.example.org';

	const before = await ui.waitForFrame((frame) =>
		frame.includes(load),
	);

	expect(request).not.toHaveBeenCalled();
	await click_on(ui, before, load);

	const after = await ui.waitForFrame((frame) =>
		frame.includes('████'),
	);

	expect(after).toMatch(/Before[\s\S]*████[\s\S]*Build[\s\S]*After/);
	expect(request).toHaveBeenCalledTimes(1);
	expect(request.mock.calls[0][0]).toEqual(new URL(badge));
	await click_on(ui, after, 'Build');
	expect(open_url).toHaveBeenCalledWith(destination);
	settings.set('remote_images', 'off');
	await ui.waitForFrame(
		(frame) =>
			frame.includes('[image: Build]') && !frame.includes('████'),
	);
	settings.set('remote_images', 'auto');
	await ui.waitForFrame((frame) => frame.includes('████'));
	expect(request).toHaveBeenCalledTimes(2);
});

test('extension image nodes render base64 and Markdown respects the same display setting', async () => {
	const extensions = offline_extensions();
	const settings = new Settings();
	settings.set('images_extensions', 'off');

	const read_image_preview = vi.fn(async () => ({
		data,
		mime: 'image/png',
	}));

	const ui = await render_app(new Conversation({ model }), {
		extensions,
		settings,
		services: test_services({ read_image_preview }),
	});

	const { view } = extensions.user.context(undefined, 'test').ui;

	const closed = view!({
		title: 'Photos',
		render: () => ({
			type: 'column',
			children: [
				{ type: 'image', source: { data }, alt: 'Photo' },
				{ type: 'markdown', content: '![Logo](logo.png)' },
			],
		}),
	});

	const hidden = await ui.waitForFrame((frame) =>
		frame.includes('[image: Photo]'),
	);

	expect(hidden).toContain('[image: Logo]');
	expect(read_image_preview).not.toHaveBeenCalled();
	settings.set('images_extensions', 'on');
	await ui.waitForFrame(
		(frame) => frame.match(/[▀▄]{2}/g)?.length === 2,
	);
	expect(read_image_preview).toHaveBeenCalledTimes(1);
	ui.mockInput.pressEscape();
	await closed;
});
