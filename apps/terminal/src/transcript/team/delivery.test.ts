import type { HarnessApi, Mail } from '@svarness/domain/harness-api';
import { themes } from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { RGBA } from 'opentui-svelte/core';
import { expect, test } from 'vite-plus/test';
import { live_extension_session } from '../../test/extensions.ts';
import { frame_with } from '../../test/frames.ts';
import NoticeBox from '../notice-box.svelte';
import { click_on, render_transcript } from '../test-transcript.ts';

test('inbox display survives a resume without parsing the model instructions', async () => {
	const { slot, chat, services } = await live_extension_session();
	let owner!: HarnessApi;
	await slot.found.register((api) => {
		owner = api;
	});
	chat.queue_paused = () => true;

	const mail: Mail = {
		id: 'm3',
		kind: 'question',
		from: 'ana',
		to: 'lead',
		text: 'Which file?',
		time: 0,
		deliveries: [],
		commands: [
			{
				command: 'lint',
				cwd: '.',
				status: 'done',
				exit_code: 0,
				output: '',
			},
		],
	};

	const prompt = 'Private routing instructions';
	const { queue } = owner.conversations()!;
	queue.deliver(mail, prompt, mail, undefined, {
		sender: mail.from,
		body: mail.text,
		heading: 'Question from agent ana • m3',
		expanded: true,
		changes: 2,
	});
	await chat.queue.send_next(chat);
	const id = services.current_session();
	services.new_session();
	services.resume_session(id);
	expect(chat.messages[0].text).toBe(prompt);
	await using ui = await render_transcript({ width: 110, chat });
	const frame = await ui.frame(mail.text);
	expect(frame).toContain(
		'⌄ Question from agent ana • m3: 1 command run, 2 changes',
	);
	expect(frame).not.toContain(prompt);
});

test.each([44, 110])(
	'local room mail uses the peer row and highlights the post at %i columns',
	async (width) => {
		const { slot, chat } = await live_extension_session();
		await using ui = await render_transcript({ width, chat });
		chat.queue_paused = () => true;

		const display = {
			sender: '@scott • #messages-sent',
			body: 'Try `test`\n```ts\nconst n = 42;\n```',
		};

		const prompt =
			'Shared room message.\nMembers: []\n[Room messages-sent • @coordinator] @scott: ' +
			display.body;

		let owner!: HarnessApi;
		await slot.found.register((api) => {
			owner = api;
		});
		const session = owner.session(new AbortController().signal)!;
		session.enqueue(prompt, undefined, display);
		const queued = await ui.frame('@scott • #messages-sent');
		expect(queued).not.toContain('Shared room message');
		await chat.queue.send_next(chat);
		expect(chat.messages[0].text).toBe(prompt);

		const folded = await ui.frame(
			'› Message from @scott • #messages-sent',
		);

		expect(folded).not.toContain('Try test');
		await click_on(ui, folded, 'Message from');
		const open = await ui.frame('const n = 42;');
		expect(open).toContain('Try test');
		expect(open).not.toContain('Shared room message');
		expect(open).not.toContain('Members:');

		const spans = ui
			.captureSpans()
			.lines.flatMap((line) => line.spans);

		const color = (text: string) =>
			spans.find((span) => span.text.includes(text))?.fg.toInts();

		const theme = ui.settings.active_theme;
		expect(color('@scott')).toEqual(
			RGBA.fromHex(theme.user).toInts(),
		);
		expect(color('#messages-sent')).toEqual(
			RGBA.fromHex(theme.muted).toInts(),
		);
		expect(color('const')).toEqual(
			RGBA.fromHex(theme.syntax.keyword).toInts(),
		);
		await click_on(ui, open, '@scott');
		await ui.gone('const n = 42;');
		ui.ctrl('t');
		await ui.frame('const n = 42;');
	},
);

test.each([44, 110])(
	'pending peer mail opens as plain text at %i columns',
	async (width) => {
		await using ui = await testRender(NoticeBox, {
			width,
			height: 14,
			props: {
				notices: [
					{
						id: 'agents',
						text: '2 unread peer messages\nAda • /other: ::check <fake>\nRex • /other: ::check <fake>',
					},
				],
				theme: themes[0],
			},
		});

		const closed = await frame_with(ui, '2 unread peer messages');
		expect(closed).not.toContain('::check');
		await click_on(ui, closed, 'unread peer');

		const open = await frame_with(ui, 'Rex');
		expect(open).toContain('::check');
		expect(open).toContain('⌄ 2 unread peer messages');
		expect(open).toContain('/other');
		expect(open).toContain('Ada');
	},
);
