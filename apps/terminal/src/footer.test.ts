import { Settings } from '@svarness/app/settings/settings.svelte';
import { Conversation } from '@svarness/core';
import type {
	ChatMessage,
	ChatModel,
	RequestRecord,
} from '@svarness/domain';
import { request_record } from '@svarness/domain/testing';
import { hint_text, shortcuts, themes } from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { RGBA } from 'opentui-svelte/core';
import { expect, onTestFinished, test } from 'vite-plus/test';
import Footer from './footer.svelte';
import { render_app } from './test/app.ts';
import { frame_with } from './test/frames.ts';

const theme = themes[0];

const hint = shortcuts(
	['/', 'commands'],
	['^T', 'thinking'],
	['F2', 'settings'],
);

const request = request_record({
	ended_at: 1,
	output_tokens: 10,
	context_window: 200_000,
});

async function footer(record?: RequestRecord, width = 84) {
	const messages: ChatMessage[] = [];

	if (record)
		messages.push({
			role: 'assistant',
			text: 'ok',
			telemetry: { requests: [record], tools: [] },
		});

	const ui = await testRender(Footer, {
		width,
		height: 3,
		props: { theme, hint, messages },
	});

	onTestFinished(() => ui.dispose());
	await ui.renderOnce();
	const frame = ui.captureCharFrame();

	return {
		frame,
		row: frame.split('\n').find((r) => r.includes('commands')),
		spans: ui.captureSpans().lines.flatMap((line) => line.spans),
	};
}

test('the footer shows the last request against the window, right of the hints', async () => {
	const { row, spans } = await footer({
		...request,
		input_tokens: 2000,
		cache_read_tokens: 38_000,
		cache_write_tokens: 2300,
	});

	expect(row).to_start_with(hint_text(hint));
	expect(spans.find((s) => s.text.trim() === '^T')?.attributes).toBe(
		1,
	);
	expect(row?.trimEnd()).to_end_with('42k / 200k (21%)');

	const meter = spans.find((s) => s.text.includes('21%'));
	expect(meter?.fg.toInts()).toEqual(
		RGBA.fromHex(theme.muted).toInts(),
	);
});

test('from 80 percent the meter takes the warning colour', async () => {
	const { spans } = await footer({
		...request,
		input_tokens: 170_000,
	});

	const meter = spans.find((s) => s.text.includes('85%'));

	expect(meter?.text).toContain('170k / 200k (85%)');
	expect(meter?.fg.toInts()).toEqual(
		RGBA.fromHex(theme.warning).toInts(),
	);
});

test.each([
	{ when: 'before a request', record: undefined },
	{
		when: 'with an unknown window',
		record: request_record({ input_tokens: 5000 }),
	},
])('there is no meter $when', async ({ record }) => {
	const { frame } = await footer(record);
	expect(frame).toContain(hint_text(hint));
	expect(frame).not.toContain('%');
});

test('on a narrow terminal the hints give up columns and the meter stays whole', async () => {
	const { row } = await footer(
		{ ...request, input_tokens: 42_000 },
		40,
	);

	expect(row?.trimEnd()).to_end_with('42k / 200k (21%)');
	expect(row).toContain('/ commands   …');
	expect(row).not.toContain('^T');
});

test('the app footer shows the meter once a reply has reported its request', async () => {
	const model: ChatModel = {
		async reply({ on_event }) {
			on_event({ type: 'text', delta: 'ok' });
			on_event({
				type: 'request',
				...request,
				input_tokens: 1200,
				cache_read_tokens: 40_800,
			});
		},
	};

	const chat = new Conversation({ model });

	const ui = await render_app(chat, { settings: new Settings() });
	await ui.renderOnce();
	expect(ui.captureCharFrame()).not.toContain('200k');
	await chat.send('hello');
	await frame_with(ui, '42k / 200k (21%)');
});
