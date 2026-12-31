import { conversation_scope } from '@svarness/app/agent/host.svelte';
import { Conversation } from '@svarness/core';
import {
	max_view_data_bytes,
	type JsonValue,
} from '@svarness/domain';
import type { ViewContext } from '@svarness/domain/harness-api';
import { RGBA } from 'opentui-svelte/core';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { render_app } from '../../test/app.ts';
import { render_extension } from '../../test/extensions.ts';
import { offline_extensions } from '../index.ts';

test.each([38, 108])(
	'a child reply renders in order with both pixel colours at %i columns without replaying the script',
	async (width) => {
		const palette = { sky: '#ff973e', lake: '#014ab8' };

		const run = vi.fn(async () => ({
			type: 'text',
			pre: true,
			children: [
				{
					type: 'span',
					fg: palette.sky,
					bg: palette.lake,
					text: '▀',
				},
				{
					type: 'span',
					fg: palette.sky,
					bg: palette.lake,
					text: '▀',
				},
			],
		}));

		const scope = conversation_scope({
			parent: {
				views: { run },
				model: {
					async reply({ views, on_event }) {
						on_event({ type: 'text', delta: 'Before sunset' });
						await views!.create('Lake', 'return private_source');
						on_event({ type: 'text', delta: 'After sunset' });
					},
				},
			},
		});

		const child = scope.create({
			name: 'artist',
			task: 'Draw the lake',
		});

		onTestFinished(() => child.dispose());
		await child.run();
		const { text, parts } = child.report;
		expect(text).toContain('data recorded');
		expect(parts).toEqual(child.transcript.at(-1)?.parts);
		expect(parts).toHaveLength(3);
		expect(JSON.stringify(parts)).not.toContain('private_source');
		const extensions = offline_extensions();

		const ui = await render_app(
			new Conversation({ model: { async reply() {} } }),
			{ extensions, width },
		);

		const { view } = extensions.user.context(undefined, 'test').ui;

		const done = view!({
			title: 'Postcard',
			render: () => ({ type: 'column', children: parts! }),
		});

		const frame = await ui.waitForFrame((s) => s.includes('▀▀'));
		expect(frame).toMatch(/Before sunset.*Lake.*▀▀.*After sunset/s);
		expect(frame).not.toContain('data recorded');

		const pixel = ui
			.captureSpans()
			.lines.flatMap((line) => line.spans)
			.find((span) => span.text.includes('▀'))!;

		expect(pixel.fg.toInts()).toEqual(
			RGBA.fromHex(palette.sky).toInts(),
		);
		expect(pixel.bg.toInts()).toEqual(
			RGBA.fromHex(palette.lake).toInts(),
		);
		expect(run).toHaveBeenCalledOnce();
		ui.mockInput.pressEscape();
		await done;
	},
);

test('extension views use chat validation and bad records do not break the surrounding view', async () => {
	const extensions = offline_extensions();

	const { frame, keys } = await render_extension(extensions, 84);

	const { view } = extensions.user.context(undefined, 'test').ui;
	let context!: ViewContext;
	let data: JsonValue = { type: 'script', text: 'bad' };

	const done = view!({
		title: 'Preview',
		mount(ctx) {
			context = ctx;
		},
		render: () => ({
			type: 'column',
			children: [
				{ type: 'view', name: 'Example', data },
				{ type: 'button', label: 'Close', on_press: context.close },
			],
		}),
	});

	expect(await frame('unsupported node type')).toContain('› Close');
	data = { type: 'text', text: 'x'.repeat(max_view_data_bytes) };
	context.refresh();
	await frame('View data is');
	data = { type: 'text', text: 'Recovered' };
	context.refresh();
	await frame('Recovered');
	data = { type: 'text', text: 'Updated' };
	context.refresh();
	expect(await frame('Updated')).not.toContain('Recovered');
	keys.pressEnter();
	await done;
});
