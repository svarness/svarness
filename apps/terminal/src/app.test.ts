import { Child } from '@svarness/app/agent/agent.svelte';
import { track_ended_agents } from '@svarness/app/agent/ended-agents.svelte';
import { create_demo } from '@svarness/app/demo';
import { take_reload } from '@svarness/app/reload';
import { revert_text } from '@svarness/app/revert-text';
import type { AppServices } from '@svarness/app/services';
import { Settings } from '@svarness/app/settings/settings.svelte';
import { test_services as services } from '@svarness/app/test/services';
import { open_test_session } from '@svarness/app/test/session';
import { set_link_root } from '@svarness/app/transcript/link-href';
import { open_context } from '@svarness/context';
import { Conversation } from '@svarness/core';
import type {
	ChatModel,
	ReplyInput,
	WidgetSource,
} from '@svarness/domain';
import { create_local_sources } from '@svarness/local';
import { themes } from '@svarness/presentation';
import { open_database } from '@svarness/sqlite';
import { until } from '@svarness/test-support';
import { writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { MouseButton, RGBA } from 'opentui-svelte/core';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import which from 'which';
import { offline_extensions } from './extensions/index.ts';
import { render_app } from './test/app.ts';
import { host_clipboard } from './test/env.ts';
import { frame_with } from './test/frames.ts';
import { image_files, png } from './test/image.ts';
import { click_on } from './transcript/test-transcript.ts';

const answer: ChatModel = {
	async reply({ on_event }) {
		on_event({ type: 'text', delta: 'ok' });
	},
};

for (const width of [48, 120])
	test(`history resumes an agent's session like any other at ${width} columns`, async () => {
		const { chat, stores, session, close } = open_test_session();
		onTestFinished(close);
		const { services } = session;
		const { workspace } = services;
		const { history } = stores;
		history.save(workspace, 'parent', [
			{ role: 'user', text: 'Coordinator' },
		]);
		history.save_agent(workspace, 'parent', 'child', 'scout', [
			{ role: 'user', text: 'Find the bug' },
		]);
		track_ended_agents(services, history, workspace);
		services.resume_session('parent');
		const ui = await mount(chat, { width, services });

		const footer = await frame_with(ui, 'Coordinator');
		expect(footer).not.toContain('Agents:');
		expect(footer).not.toContain('/agents');
		await ui.mockInput.typeText('/agents s');
		expect(await frame_with(ui, '/agents s')).not.toContain(
			'› scout',
		);
		ui.mockInput.pressKey('c', { ctrl: true });
		expect(services.ended_agents?.()[0].hide()).toBe(true);
		expect(services.ended_agents?.()).toEqual([]);
		await ui.mockInput.typeText('/history');
		ui.mockInput.pressEnter();
		await ui.waitForFrame((s) => s.includes('↳ Agent scout'));
		ui.mockInput.pressArrow('down');
		ui.mockInput.pressEnter();
		await ui.waitForFrame((s) => !s.includes('Workspace history'));
		expect(services.current_session()).toBe('child');
		expect(services.saved_agent_name?.()).toBe('scout');
		expect(services.agent_parent?.()).toBe('parent');
		expect(chat.messages.map((m) => m.text)).toEqual([
			'Find the bug',
		]);
	});

type MountOptions = {
	extensions?: ReturnType<typeof offline_extensions>;
	services?: AppServices;
	settings?: Settings;
	height?: number;
	width?: number;
	welcome?: string;
	cwd?: string;
	now?: () => number;
};

async function mount(
	conversation: Conversation,
	{
		services: app_services,
		extensions = offline_extensions(),
		settings = new Settings(),
		height = 24,
		width = 84,
		welcome,
		cwd,
		now,
	}: MountOptions = {},
) {
	await extensions.user.ready;

	return render_app(conversation, {
		width,
		height,
		exit_on_ctrl_c: false,
		services: app_services,
		extensions,
		settings,
		welcome,
		cwd,
		now,
	});
}

test.each([48, 120])(
	'the pointer follows file and web links in a reply at %i columns',
	async (width) => {
		set_link_root(process.cwd());
		onTestFinished(() => set_link_root(''));
		const chat = new Conversation({ model: answer });
		chat.restore([
			{
				role: 'assistant',
				text: ':file[README.md](path="README.md") plain [GitHub](https://github.com)',
			},
		]);
		const ui = await mount(chat, { width, services: services() });
		const rows = (await frame_with(ui, 'GitHub')).split('\n');
		const y = rows.findIndex((row) => row.includes('GitHub'));
		const pointer = vi.spyOn(ui.renderer, 'setMousePointer');

		await ui.mockMouse.moveTo(rows[y].indexOf('README.md'), y);
		expect(pointer).toHaveBeenLastCalledWith('pointer');
		await ui.mockMouse.moveTo(rows[y].indexOf('plain'), y);
		expect(pointer).toHaveBeenLastCalledWith('default');
		await ui.mockMouse.moveTo(rows[y].indexOf('GitHub'), y);
		expect(pointer).toHaveBeenLastCalledWith('pointer');
		await ui.mockMouse.moveTo(0, 0);
		expect(pointer).toHaveBeenLastCalledWith('default');
	},
);

test('scrolling a link away from a stationary mouse restores the pointer', async () => {
	const chat = new Conversation({ model: answer });
	chat.restore([
		{
			role: 'assistant',
			text:
				'plain  \n'.repeat(40) +
				'[GitHub](https://github.com)  \nend',
		},
	]);
	const ui = await mount(chat, { services: services() });
	const rows = (await frame_with(ui, 'GitHub')).split('\n');
	const y = rows.findIndex((row) => row.includes('GitHub'));
	const x = rows[y].indexOf('GitHub');
	const pointer = vi.spyOn(ui.renderer, 'setMousePointer');

	await ui.mockMouse.moveTo(x, y);
	expect(pointer).toHaveBeenLastCalledWith('pointer');
	await ui.mockMouse.scroll(x, y, 'up');
	await ui.waitForFrame((frame) =>
		frame.split('\n')[y].includes('plain'),
	);
	expect(pointer).toHaveBeenLastCalledWith('default');
});

test.each([48, 120])(
	'reply links open on click, not drag, at %i columns',
	async (width) => {
		const chat = new Conversation({ model: answer });
		const opened: string[] = [];
		const url = 'https://github.com/chalk/ansi-regex';
		const mail = 'mailto:dev@example.org';
		chat.restore([
			{
				role: 'assistant',
				text: `[package](${url}) [bad](javascript:alert)\n\n[email](${mail})`,
			},
		]);

		const ui = await mount(chat, {
			width,
			services: services({
				open_url: async (href) => (opened.push(href), true),
			}),
		});

		const rows = (await frame_with(ui, 'package')).split('\n');
		const y = rows.findIndex((line) => line.includes('package'));
		const x = rows[y].indexOf('package');

		const terminal_copy = vi
			.spyOn(ui.renderer, 'copyToClipboardOSC52')
			.mockReturnValue(false);

		host_clipboard.writeText.mockResolvedValueOnce({
			status: 'written',
		});
		await ui.mockMouse.drag(x, y, x + 3, y);
		await frame_with(ui, 'Copied');
		expect(terminal_copy).not.toHaveBeenCalled();
		const bad = rows.findIndex((line) => line.includes('bad'));
		await ui.mockMouse.click(rows[bad].indexOf('bad'), bad);
		expect(opened).toEqual([]);
		await ui.mockMouse.click(x, y);
		expect(opened).toEqual([url]);

		const target = rows.findIndex((line) => line.includes('github'));

		await ui.mockMouse.click(
			rows[target].indexOf('github'),
			target,
			MouseButton.LEFT,
			{ modifiers: { ctrl: true } },
		);
		await click_on(ui, await frame_with(ui, 'email'), 'email');
		expect(opened).toEqual([url, url, mail]);
	},
);

const preview_open = /╭─+ File preview ─+╮/;

test.each([
	[48, 'See (README.md:89).'],
	[120, '`README.md:89`'],
] as const)(
	'file references center and highlight the source line at %i columns',
	async (width, text) => {
		set_link_root(process.cwd());
		onTestFinished(() => set_link_root(''));
		const chat = new Conversation({ model: answer });
		const label = 'README.md:89';
		chat.restore([{ role: 'assistant', text }]);

		const ui = await mount(chat, {
			width,
			services: services({
				async read_file() {
					return [
						'wrapped text '.repeat(120),
						...Array(87).fill('before'),
						'# Target',
						...Array(30).fill('after'),
					].join('\n');
				},
			}),
		});

		await click_on(ui, await frame_with(ui, label), label);

		const frame = await ui.waitForFrame(
			(s) => preview_open.test(s) && s.includes('# Target'),
		);

		const rows = frame.split('\n');
		const row = rows.findIndex((s) => s.includes('# Target'));
		expect(rows[row]).toMatch(/89\s+# Target/);
		expect(Math.abs(row - rows.length / 2)).toBeLessThan(3);
		const { lines } = ui.captureSpans();

		const background = (i: number, text: string) =>
			lines[i].spans.find((s) => s.text.includes(text))?.bg.toInts();

		expect(background(row - 1, 'before')).toBeDefined();
		expect(background(row, 'Target')).toBeDefined();
		expect(background(row, 'Target')).not.toEqual(
			background(row - 1, 'before'),
		);
		ui.mockInput.pressTab();
		await frame_with(ui, 'Tab source');
		ui.mockInput.pressTab();
		await frame_with(ui, '# Target');
	},
);

test.each([48, 120])(
	'links and read rows preview external files at %i columns',
	async (width) => {
		set_link_root(join(process.cwd(), 'src'));
		onTestFinished(() => set_link_root(''));

		const chat = new Conversation({
			model: {
				async reply({ on_event }) {
					on_event({
						type: 'read',
						path: '../package.json',
						failed: false,
					});
					on_event({
						type: 'text',
						delta: '[manifest](../package.json)',
					});
				},
			},
		});

		await chat.send('show file');
		const paths: string[] = [];

		// A closing panel still takes clicks for a moment after it slides away.
		const settings = new Settings();
		settings.set('reduce_motion', 'on');

		const ui = await mount(chat, {
			width,
			settings,
			services: services({
				async read_file(path) {
					paths.push(path);

					return JSON.stringify(
						[
							'Preview text',
							42,
							...Array.from({ length: 24 }, (_, i) => `row ${i}`),
							'Last row',
						],
						null,
						2,
					);
				},
			}),
		});

		expect(paths).toEqual([]);

		for (const label of ['manifest', 'Read ../package.json']) {
			await click_on(ui, await frame_with(ui, label), label);

			const frame = await ui.waitForFrame(
				(s) => s.includes('Preview text') && preview_open.test(s),
			);

			expect(frame.includes('manifest')).toBe(width === 120);
			expect(frame.indexOf('Esc close')).toBeGreaterThan(
				frame.indexOf('Preview text'),
			);

			const number = ui
				.captureSpans()
				.lines.flatMap((line) => line.spans)
				.find((span) => span.text.trim() === '42');

			expect(number?.fg.toInts()).toEqual(
				RGBA.fromHex(themes[0].syntax.number).toInts(),
			);

			for (let i = 0; i < 8; i++)
				await ui.mockMouse.scroll(width - 8, 8, 'down');

			const scrolled = await ui.waitForFrame((s) =>
				s.includes('row 20'),
			);

			expect(scrolled).not.toContain('Preview text');
			ui.mockInput.pressKey('\x1b[6~');
			await frame_with(ui, 'Last row');
			ui.mockInput.pressEscape();
			await ui.waitForFrame((s) => !/^.*╭/.test(s));
		}

		expect(paths).toEqual(
			Array(2).fill(join(process.cwd(), 'package.json')),
		);
	},
);

test('Tab switches a rendered Markdown preview to source and back without rereading', async () => {
	set_link_root(process.cwd());
	onTestFinished(() => set_link_root(''));
	const chat = new Conversation({ model: answer });
	chat.restore([
		{ role: 'assistant', text: ':file[guide](path="README.md")' },
	]);
	let reads = 0;

	const ui = await mount(chat, {
		width: 120,
		services: services({
			async read_file() {
				reads++;

				return '# Welcome\n\nA **short** guide.\n\n```ts\nconst n = 42;\n```';
			},
		}),
	});

	await click_on(ui, await frame_with(ui, 'guide'), 'guide');

	const rendered = await ui.waitForFrame(
		(s) => s.includes('A short guide.') && preview_open.test(s),
	);

	expect(rendered).not.toContain('# Welcome');
	expect(rendered).toContain('const n = 42;');
	ui.mockInput.pressTab();
	const source = await frame_with(ui, 'A **short** guide.');
	expect(source).toContain('# Welcome');
	expect(source).toContain('```ts');
	ui.mockInput.pressTab();
	await frame_with(ui, 'A short guide.');
	expect(reads).toBe(1);
	await ui.mockMouse.click(2, 3, MouseButton.LEFT);
	await ui.waitForFrame((s) => !/^.*╭/.test(s));
});

test.each([48, 120])(
	'Home and End stay on the current composer line at %i columns',
	async (width) => {
		const ui = await mount(new Conversation({ model: answer }), {
			width,
		});

		const keys = ui.mockInput;
		await keys.pasteBracketedText('first\nmiddle\nlast');
		await frame_with(ui, 'middle');
		keys.pressArrow('up');
		keys.pressKey('HOME');
		keys.pressKey('[');
		keys.pressKey('END');
		keys.pressKey(']');
		await frame_with(ui, '[middle]');
	},
);

test('right-click pastes once at the caret without sending or opening a panel', async () => {
	const chat = new Conversation({ model: answer });
	const ui = await mount(chat);
	host_clipboard.read.mockResolvedValueOnce({
		status: 'read',
		representation: {
			mimeType: 'text/plain',
			bytes: new TextEncoder().encode('one\ntwo'),
		},
	});

	await ui.renderOnce();
	await ui.mockInput.typeText('ab');
	ui.mockInput.pressArrow('left');
	await ui.renderOnce();
	await ui.mockMouse.click(4, 3, MouseButton.LEFT);
	expect(host_clipboard.read).not.toHaveBeenCalled();
	await ui.mockMouse.click(4, 3, MouseButton.RIGHT);
	const frame = await frame_with(ui, 'twob');
	expect(frame).toContain('aone');
	expect(host_clipboard.read).toHaveBeenCalledExactlyOnceWith({
		preferredTypes: ['text/plain'],
	});
	expect(chat.messages).toHaveLength(0);
});

async function with_demo(
	run: (
		ui: Awaited<ReturnType<typeof mount>>,
		chat: Conversation,
		cwd: string,
	) => Promise<void>,
	height = 24,
	app_services?: AppServices,
	now?: () => number,
) {
	const demo = await create_demo();

	const context = open_context(open_database(':memory:')).store(
		'demo',
		'session',
	);

	const chat = new Conversation({
		model: demo.model,
		writer: demo.tools.writer,
		sources: create_local_sources({
			cwd: demo.cwd,
			read: demo.tools.read,
		}),
		views: { run: demo.tools.view_script },
		context: () => context,
	});

	const ui = await mount(chat, {
		services: app_services,
		height,
		welcome: demo.welcome,
		now,
	});

	try {
		await run(ui, chat, demo.cwd);
	} finally {
		await ui.dispose();
		chat.dispose();
		await demo.cleanup();
	}
}

test('a view that fails to render shows a one-line warning, not the app error', async () => {
	const model: ChatModel = {
		async reply({ on_event, views }) {
			on_event({ type: 'text', delta: 'Bad.' });
			await views!.create(
				'bad',
				'<Text>{data.n.toFixed(2)}</Text>',
				'return 1',
			);
		},
	};

	const chat = new Conversation({
		model,
		views: { run: async () => ({ n: 'not a number' }) },
	});

	const ui = await mount(chat);

	await ui.mockInput.typeText('go');
	ui.mockInput.pressEnter();
	const frame = await frame_with(ui, '⚠ view');
	expect(frame).toContain('⚠ view "bad":');
	expect(frame).toContain('toFixed');
});

test('a demo edit applies at once and shows the inline diff', () =>
	with_demo(async (ui, chat, cwd) => {
		const frame = await fix_greeting(ui, chat);
		const summary = '› Edited greet.ts';
		expect(frame).toContain(summary);
		expect(frame.split('Edited greet.ts')).toHaveLength(2);
		expect(frame).toMatch(/Edited greet\.ts.*Updated greet\.ts/s);
		expect(frame).not.toContain('return "Hello";');
		const rows = frame.split('\n');
		const row = rows.findIndex((line) => line.includes(summary));
		await ui.mockMouse.click(rows[row].indexOf(summary), row);
		const details = await frame_with(ui, 'return `Hello, ${name}!`;');
		expect(details.split('\n')[row]).toContain('⌄ Edited greet.ts');
		expect(details).toContain('return "Hello";');
		ui.mockInput.pressKey('\x1b[1;5F');
		await frame_with(ui, 'Updated greet.ts to greet by name.');
		expect(await readFile(join(cwd, 'greet.ts'), 'utf8')).toContain(
			'Hello, ${name}!',
		);
	}, 18));

test('a usage directive in a reply shows live totals from the app services', async () => {
	let turns = 0;

	const chat = new Conversation({
		model: {
			async reply({ on_event }) {
				on_event({ type: 'text', delta: '::usage(scope=session)' });
			},
		},
	});

	const ui = await mount(chat, {
		services: services({
			usage: () => ({
				totals: {
					turns: ++turns,
					requests: 1,
					tools: 0,
					tool_errors: 0,
					input_tokens: 10,
					output_tokens: 5,
					cache_read_tokens: 0,
					cost_usd: 0,
					duration_ms: 1000,
				},
				tools: [],
			}),
		}),
	});

	await ui.mockInput.typeText('hi');
	ui.mockInput.pressEnter();
	await ui.waitForFrame((s) => s.includes('This session: 1 turn'));
	await ui.mockInput.typeText('again');
	ui.mockInput.pressEnter();
	await ui.waitForFrame((s) => s.includes('This session: 3 turns'));
});

test('a command runs at once, and the reply shows its block and its output', async () => {
	const ran: string[] = [];

	const chat = new Conversation({
		model: {
			async reply({ on_event, on_command }) {
				on_event({ type: 'text', delta: 'Running the tests.' });
				await on_command!({
					command: 'pnpm test',
					timeout_seconds: 5,
				});
				on_event({ type: 'text', delta: 'All done.' });
			},
		},
		shell: {
			cwd: '/work/project',
			async run(command, { on_output }) {
				ran.push(command);
				on_output('3 pass\n');

				return {
					exit_code: 0,
					timed_out: false,
					output: '3 pass\n',
					omitted: 0,
				};
			},
		},
	});

	const ui = await mount(chat);

	await ui.mockInput.typeText('test it');
	ui.mockInput.pressEnter();
	await until(() => chat.phase === 'idle');

	const done = await ui.waitForFrame((s) => s.includes('All done.'));

	expect(ran).toEqual(['pnpm test']);
	expect(done).toContain('› Ran $ pnpm test');
	expect(done).not.toContain('3 pass');
	ui.mockInput.pressKey('o', { ctrl: true });
	const output = await ui.waitForFrame((s) => s.includes('3 pass'));
	expect(output).toContain('Ran $ pnpm test  exit 0');
	ui.mockInput.pressKey('o', { ctrl: true });

	const closed = await ui.waitForFrame((s) => !s.includes('3 pass'));

	expect(closed).toContain('› Ran $ pnpm test');
});

test('Esc stops a streaming reply', async () => {
	let started!: () => void;

	const ready = new Promise<void>((resolve) => {
		started = resolve;
	});

	const chat = new Conversation({
		model: {
			async reply({ on_event, signal }) {
				on_event({ type: 'text', delta: 'Partial answer' });
				started();
				await new Promise((_, reject) =>
					signal.addEventListener('abort', () =>
						reject(signal.reason),
					),
				);
			},
		},
	});

	const ui = await mount(chat);

	await ui.mockInput.typeText('long question');
	ui.mockInput.pressEnter();
	await ready;
	await ui.waitForFrame((s) => s.includes('Esc stop'));
	ui.mockInput.pressEscape();
	await ui.waitForFrame(
		(s) =>
			s.includes('Partial answer') &&
			s.includes('Stopped.') &&
			chat.phase === 'idle',
	);
	expect(chat.phase).toBe('idle');
});

test('thinking stays on the composer until the provider ends it, before a tool runs', async () => {
	const ready = Promise.withResolvers<ReplyInput>();
	const finish = Promise.withResolvers<void>();

	const chat = new Conversation({
		model: {
			async reply(input) {
				ready.resolve(input);
				await finish.promise;
			},
		},
	});

	const ui = await mount(chat);
	await ui.mockInput.typeText('why');
	ui.mockInput.pressEnter();
	const { on_event } = await ready.promise;

	try {
		on_event({
			type: 'thinking',
			delta:
				'**Checking the cache**\nFirst consider the cache.\nThen read `config.ts`',
		});
		const thinking = await frame_with(ui, 'Checking the cache');
		expect(thinking).toMatch(
			/╭[^\n]*Thinking… \d+s • Checking the cache/,
		);
		expect(thinking).not.toMatch(/First consider|Then read/);
		ui.mockInput.pressKey('t', { ctrl: true });
		const live = await frame_with(ui, 'Then read config.ts');
		expect(live).toContain('⌄ Thinking…');
		on_event({ type: 'thinking', delta: ' and its tests' });
		await frame_with(ui, 'config.ts and its tests');
		on_event({ type: 'thinking_end' });
		const ended = await frame_with(ui, '⌄ Thought for');
		expect(ended).toContain('First consider the cache');
		expect(ended).toContain('Working…');
		expect(ended).not.toContain('Thinking…');
		ui.mockInput.pressKey('t', { ctrl: true });
		on_event({ type: 'tool_start', call_id: '1', name: 'read' });
		const tool = await frame_with(ui, 'Reading files…');
		expect(tool).not.toMatch(/Thought for|Then read config/);
		on_event({ type: 'text', delta: 'All done' });
		expect(await frame_with(ui, 'All done')).not.toContain(
			'Reading files…',
		);
	} finally {
		finish.resolve();
	}
});

test('a slow reply with no reasoning text only shows progress in the composer', async () => {
	const chat = new Conversation({
		model: {
			async reply({ on_event }) {
				await sleep(1100);
				on_event({ type: 'text', delta: 'Answer' });
			},
		},
	});

	const ui = await mount(chat);

	await ui.mockInput.typeText('q');
	ui.mockInput.pressEnter();
	const waiting = await frame_with(ui, 'Working…');
	expect(waiting).not.toContain('Thinking…');
	expect(await frame_with(ui, 'Answer')).not.toContain('Thought for');
});

test('streamed Markdown, scrolled transcript and draft survive updates and the theme picker', async () => {
	let input!: ReplyInput;
	let finish!: () => void;
	const requests: string[] = [];

	const chat = new Conversation({
		model: {
			async reply(turn) {
				requests.push(turn.messages.at(-1)!.text);

				if (requests.length > 1) {
					turn.on_event({ type: 'text', delta: 'Done.' });

					return;
				}

				input = turn;

				return new Promise<void>((done) => {
					finish = done;
				});
			},
		},
	});

	const ui = await mount(chat);
	const keys = ui.mockInput;

	await keys.typeText('Explain this');
	keys.pressEnter();
	await frame_with(ui, 'Working…');
	input.on_event({
		type: 'tool_start',
		call_id: 'c',
		name: 'read',
	});
	input.on_event({
		type: 'text',
		delta: '## Outline\n\nSome **bold** and `inline` text.\n\n',
	});

	const markdown = await ui.waitForFrame((s) =>
		s.includes('Some bold and inline text.'),
	);

	expect(markdown).toContain('Working…');
	expect(markdown).not.toContain('Using read');
	expect(markdown).not.toContain('**bold**');
	await keys.typeText('next question');
	expect(requests).toEqual(['Explain this']);
	input.on_event({
		type: 'text',
		delta:
			Array.from({ length: 45 }, (_, i) => `- Point ${i}`).join(
				'\n',
			) + '\n\nEnd marker.\n\n',
	});
	await ui.waitForFrame((s) => s.includes('End marker.'));
	keys.pressKey('\x1b[5~');

	const back = await ui.waitForFrame(
		(s) => s.includes('Point') && !s.includes('End marker.'),
	);

	const anchor = back.match(/Point \d+/)![0];
	input.on_event({ type: 'text', delta: 'Another **chunk**.\n\n' });
	await ui.waitForFrame(
		(s) => s.includes(anchor) && s.includes('next question'),
	);
	keys.pressKey('F6');
	await ui.waitForFrame((s) => s.includes(themes[1].name));
	keys.pressArrow('down');
	keys.pressEnter();
	await ui.waitForFrame(
		(s) =>
			!s.includes('Theme') &&
			s.includes('next question') &&
			s.includes(anchor),
	);
	finish();
	await ui.waitForFrame(() => chat.phase === 'idle');
	await keys.typeText('!');
	keys.pressEnter();
	await ui.waitForFrame((s) => s.includes('Done.'));
	expect(requests).toEqual(['Explain this', 'next question!']);
});

test.each(
	[48, 120].flatMap((width) => [
		{
			width,
			key: '/',
			first: '/help',
			second: '/settings',
			last: '/resume  ',
		},
		{ width, key: '@', first: 'a.ts', second: 'b.ts', last: 'h.ts' },
	]),
)(
	'$key unfolds only on opening and respects Reduce motion at $width columns',
	async ({ width, key, first, second, last }) => {
		const chat = new Conversation({ model: answer });
		const settings = new Settings();

		const ui = await mount(chat, {
			width,
			settings,
			services: services({
				async list_files() {
					return {
						entries: Array.from('abcdefgh', (name) => name + '.ts'),
						omitted: false,
					};
				},
			}),
		});

		const keys = ui.mockInput;

		await keys.typeText(key);
		expect(await frame_with(ui, '› ' + first)).not.toContain(last);
		keys.pressArrow('down');
		expect(await frame_with(ui, '› ' + second)).toContain(last);
		keys.pressEscape();
		await ui.waitForFrame((s) => !s.includes(last));
		keys.pressBackspace();
		await ui.renderOnce();
		settings.set('reduce_motion', 'on');
		await keys.typeText(key);
		expect(await frame_with(ui, '› ' + first)).toContain(last);
	},
);

test('slash discovery filters without losing focus, accepts mouse and keyboard choices, and runs a command locally', async () => {
	const chat = new Conversation({ model: answer });

	const named: string[] = [],
		saved: (string | undefined)[] = [];

	const settings = new Settings(
		{
			getSetting: (key) =>
				key === 'theme' ? themes[1].name : undefined,
			setSetting: (key, value) => {
				if (key === 'theme') saved.push(value);
			},
		},
		'/w',
	);

	const ui = await mount(chat, {
		services: services({
			rename_session(title) {
				named.push(title);

				return title;
			},
		}),
		settings,
	});

	const keys = ui.mockInput;

	expect(settings.theme).toBe(themes[1].name);
	await keys.typeText('/');
	await ui.waitForFrame(
		(s) => s.includes('/help  ') && s.includes('/settings  '),
	);
	keys.pressEscape();
	await ui.waitForFrame((s) => !s.includes('/help  '));
	await keys.typeText('nam');

	const filtered = await ui.waitForFrame(
		(s) => s.includes('› /name  ') && !s.includes('/help  '),
	);

	const rows = filtered.split('\n');

	const row = rows.findIndex((line) => line.includes('› /name'));

	await ui.mockMouse.click(rows[row].indexOf('/name'), row);
	await ui.waitForFrame(
		(s) => s.includes('/name') && !s.includes('› /name'),
	);
	expect(named).toEqual([]);
	await keys.typeText('slash discovery');
	keys.pressEnter();
	await ui.waitForFrame((s) =>
		s.includes('Session named: slash discovery'),
	);
	expect(named).toEqual(['slash discovery']);
	await keys.typeText('/');
	await ui.waitForFrame((s) => s.includes('› /help'));
	keys.pressArrow('down');
	keys.pressArrow('down');
	keys.pressEnter();
	await ui.waitForFrame((s) => s.includes(`› ${themes[1].name}`));
	keys.pressArrow('up');
	keys.pressEnter();
	await ui.waitForFrame((s) => !s.includes(`› ${themes[0].name}`));
	expect(settings.theme).toBe(themes[0].name);
	expect(saved).toEqual([themes[0].name]);
	await keys.typeText('/tools');
	keys.pressEnter();
	await ui.waitForFrame((s) =>
		s.includes('codemode: Run JavaScript'),
	);
	expect(chat.messages).toEqual([]);
});

test('Tab takes a suggestion only into an empty draft and leaves the caret at the end', async () => {
	const chat = new Conversation({
		model: { ...answer, suggest: async () => '修正する' },
	});

	const ui = await mount(chat);
	const keys = ui.mockInput;

	function press_tab() {
		let handled = false;
		ui.renderer.keyInput.once('keypress', (key) => {
			handled = key.defaultPrevented;
		});
		keys.pressKey('\t');

		return handled;
	}

	await frame_with(ui, 'Ask a question');
	expect(press_tab()).toBe(false);
	await keys.typeText('start');
	keys.pressEnter();
	await frame_with(ui, 'Tab take suggestion');
	await keys.typeText('x');
	expect(press_tab()).toBe(false);
	await keys.typeText('y');
	await frame_with(ui, 'xy');
	keys.pressBackspace();
	keys.pressBackspace();
	await frame_with(ui, '修正する');
	expect(press_tab()).toBe(true);
	await keys.typeText('!');
	const frame = await frame_with(ui, '修正する!');
	expect(frame).not.toContain('Tab take suggestion');
	expect(chat.messages).toHaveLength(2);
});

test.each([48, 120])(
	'/skills suggests a workflow without sending a message at %i columns',
	async (width) => {
		const chat = new Conversation({ model: answer });

		const ui = await mount(chat, {
			width,
			services: services({
				agent_info: () => ({ files: [], skills: [], warnings: [] }),
			}),
		});

		await ui.mockInput.typeText('/skills');
		ui.mockInput.pressEnter();
		const frame = await frame_with(ui, 'workflow');
		expect(frame).toContain('Save what we just did');
		expect(chat.messages).toEqual([]);
	},
);

test.each([48, 132])(
	'fuzzy file picker previews only on request at %i columns',
	async (width) => {
		const chat = new Conversation({ model: answer });
		const reads: string[] = [];

		const ui = await mount(chat, {
			width,
			services: services({
				async list_files() {
					return {
						entries: [
							'src/command-picker.ts',
							'docs/command-picker.md',
						],
						omitted: false,
					};
				},
				async read_file(path) {
					reads.push(path);

					return 'const preview = true;';
				},
			}),
		});

		const keys = ui.mockInput;

		await keys.typeText('@cmdpick');
		await ui.waitForFrame(
			(s) => s.includes('› command-picker.ts') && s.includes('src/'),
		);
		expect(reads).toEqual([]);
		keys.pressKey('g', { ctrl: true });
		await ui.waitForFrame((s) => s.includes('const preview = true;'));
		keys.pressArrow('down');
		await ui.waitForFrame(
			(s) =>
				s.includes('› command-picker.md') &&
				!s.includes('const preview'),
		);
		keys.pressEnter();
		await ui.waitForFrame(
			(s) =>
				s.includes('@docs/command-picker.md') &&
				!s.includes('Workspace files'),
		);
		expect(reads).toEqual(['src/command-picker.ts']);
		expect(chat.messages).toHaveLength(0);
	},
);

test('file picker navigates folders and inserts a quoted reference without sending', async () => {
	const directories: string[] = [],
		messages: string[] = [];

	const chat = new Conversation({
		model: {
			async reply({ messages: turn }) {
				messages.push(turn.at(-1)!.text);
			},
		},
	});

	const ui = await mount(chat, {
		services: services({
			async list_files(directory) {
				directories.push(directory);

				return {
					entries:
						directory === '.'
							? ['README.md', 'my docs/']
							: ['about us.md'],
					omitted: false,
				};
			},
		}),
	});

	const keys = ui.mockInput;

	await keys.typeText('ask me@example.org about  please');

	for (let i = 0; i < 7; i++) keys.pressArrow('left');
	await keys.typeText('@my');
	await ui.waitForFrame((s) => s.includes('› my docs/'));
	keys.pressTab();
	await ui.waitForFrame((s) => s.includes('› about us.md'));
	keys.pressEnter();
	await ui.waitForFrame(
		(s) =>
			!s.includes('Workspace files') &&
			s.includes('@"my docs/about us.md"'),
	);
	expect(directories).toEqual(['.', 'my docs/']);
	expect(messages).toEqual([]);
	keys.pressEnter();
	await ui.waitForFrame(() => messages.length === 1);
	expect(messages).toEqual([
		'ask me@example.org about @"my docs/about us.md" please',
	]);
});

test.each([48, 120])(
	'Tab completes a direct recipient in place at %i columns',
	async (width) => {
		const extensions = offline_extensions();
		const send = vi.fn(async (_body: string) => 'sent');
		await extensions.user.found.register((api) => {
			api.register_mentions({
				command: '/room',
				title: 'Recipients',
				scoped_title: 'Members',
				async targets() {
					return [
						{
							name: 'Code Review',
							kind: 'Session',
							detail: 'test',
							send,
						},
					];
				},
			});
		});
		const chat = new Conversation({ model: answer });

		const ui = await mount(chat, {
			width,
			extensions,
			services: services(),
		});

		const keys = ui.mockInput;
		await keys.typeText('Check  now');

		for (let i = 0; i < 4; i++) keys.pressArrow('left');
		await keys.typeText('@cod');
		await frame_with(ui, 'Code Review');
		keys.pressTab();
		const frame = await frame_with(ui, 'Check @"Code Review" now');
		expect(frame).toContain('To Session: Code Review');
		expect(frame).not.toContain('References');
		await keys.typeText('this ');
		await frame_with(ui, 'Check @"Code Review" this now');
		keys.pressKey('a', { ctrl: true });
		await keys.typeText('Please ');
		await frame_with(ui, 'Please Check @"Code Review" this now');
		keys.pressEnter();
		await until(() => send.mock.calls.length === 1);
		expect(send).toHaveBeenCalledWith('Please Check this now');
		expect(chat.messages).toHaveLength(0);
	},
);

async function history_app(width?: number) {
	const { chat, stores, session, close } = open_test_session(answer);
	onTestFinished(close);
	const { services } = session;
	const ui = await mount(chat, { services, width });
	const keys = ui.mockInput;

	async function submit(text: string) {
		await keys.typeText(text);
		keys.pressEnter();
	}

	return {
		chat,
		history: stores.history,
		services,
		ui,
		keys,
		submit,
	};
}

test.each([
	{ width: 48, command: '/fork', title: 'Question' },
	{
		width: 120,
		command: '/fork alternative-design',
		title: 'alternative-design',
	},
])(
	'$command copies the latest reply and /history switches both ways at $width columns',
	async ({ width, command, title }) => {
		const { chat, services, ui, keys, submit } =
			await history_app(width);

		const parent = services.current_session();
		await chat.send('Question');
		services.rename_session('Original');
		await submit(command);
		await frame_with(ui, 'Switched to a fork');
		const fork = services.current_session();
		expect(fork).not.toBe(parent);
		const transcript = () => chat.messages.map((m) => m.text);
		expect(transcript()).toEqual(['Question', 'ok']);

		await submit('Other approach');
		await until(
			() => chat.phase === 'idle' && chat.messages.length === 4,
		);
		await submit('/history');
		const list = await frame_with(ui, `↳ ${title} (fork)`);
		expect(list).toContain('› Original');
		keys.pressEnter();
		await until(() => services.current_session() === parent);
		expect(transcript()).toEqual(['Question', 'ok']);

		await submit('/history');
		await frame_with(ui, `↳ ${title} (fork)`);
		keys.pressArrow('down');
		keys.pressEnter();
		await until(() => services.current_session() === fork);
		expect(transcript()).toEqual([
			'Question',
			'ok',
			'Other approach',
			'ok',
		]);
	},
);

test('/history and /resume search saved replies; /new starts fresh', async () => {
	const { chat, history, services, ui, keys, submit } =
		await history_app();

	const { workspace } = services;
	const initial = services.current_session();
	history.save(workspace, 'a', [
		{ role: 'user', text: 'First question' },
	]);
	history.save(workspace, 'b', [
		{ role: 'user', text: 'Earlier thread' },
		{ role: 'assistant', text: 'Look for the needle' },
	]);

	async function open_list(command: string) {
		await submit(command);
		const list = await frame_with(ui, 'Workspace history');
		expect(list).toContain('First question');
		expect(list).toContain('Earlier thread');
		expect(services.current_session()).toBe(initial);
	}

	await open_list('/resume');
	keys.pressEscape();
	await ui.waitForFrame((s) => !s.includes('Workspace history'));
	await open_list('/history');
	await keys.typeText('needlex');
	await frame_with(ui, 'No matches');
	keys.pressEnter();
	expect(services.current_session()).toBe(initial);
	keys.pressBackspace();
	const match = await frame_with(ui, '› Earlier thread');
	expect(match).not.toContain('First question');
	keys.pressEnter();
	const resumed = await frame_with(ui, 'Look for the needle');
	expect(resumed).not.toContain('Workspace history');
	expect(services.current_session()).toBe('b');

	await submit('/new');

	const fresh = await frame_with(
		ui,
		'Started a new workspace session',
	);

	expect(fresh).not.toContain('Look for the needle');
	expect(services.current_session()).not.toBe('b');
	expect(chat.messages).toEqual([]);
});

test('a failed chat request restores the unsent draft without replacing newer typing', async () => {
	let reject!: (error: Error) => void;

	const chat = new Conversation({
		model: {
			reply() {
				return new Promise<void>((_resolve, fail) => {
					reject = fail;
				});
			},
		},
	});

	const ui = await mount(chat);

	await ui.mockInput.typeText('original question');
	ui.mockInput.pressEnter();
	await frame_with(ui, 'Working…');
	reject(Error('Unavailable'));
	await ui.waitForFrame(
		(s) =>
			s.includes('Request failed: Unavailable') &&
			s.includes('original question'),
	);
	ui.mockInput.pressEnter();
	await frame_with(ui, 'Working…');
	await ui.mockInput.typeText('new draft');
	reject(Error('Still unavailable'));
	await ui.waitForFrame(
		(s) =>
			s.includes('Still unavailable') &&
			s.includes('new draft') &&
			!s.includes('original question'),
	);
});

test('a finished reply shows its time, Ctrl+T its usage, and /usage prints session and workspace totals', async () => {
	const chat = new Conversation({
		model: {
			async reply({ on_event }) {
				on_event({ type: 'text', delta: 'ok' });
				on_event({
					type: 'request',
					model: 'gpt-x',
					started_at: 1000,
					ended_at: 3500,
					input_tokens: 12_300,
					output_tokens: 450,
					cache_read_tokens: 0,
					cache_write_tokens: 0,
					cost_usd: 0.0123,
				});
			},
		},
	});

	const scopes: string[] = [];

	const totals = (turns: number) => ({
		turns,
		requests: turns * 2,
		tools: 3,
		tool_errors: 1,
		input_tokens: 2500,
		output_tokens: 90,
		cache_read_tokens: 0,
		cost_usd: 0,
		duration_ms: 4000,
	});

	const ui = await mount(chat, {
		services: services({
			usage(scope) {
				scopes.push(scope);

				return {
					totals: totals(scope === 'session' ? 1 : 5),
					tools: [{ name: 'read', calls: 3, errors: 1, avg_ms: 12 }],
				};
			},
		}),
	});

	const keys = ui.mockInput;

	await keys.typeText('hello');
	keys.pressEnter();
	expect(await frame_with(ui, 'Worked for 2.5s')).not.toContain(
		'1 request',
	);
	keys.pressKey('t', { ctrl: true });
	await frame_with(
		ui,
		'gpt-x  1 request  │  ↑12k  ↓450  │  $0.01  2.5s',
	);
	await keys.typeText('/usage');
	keys.pressEnter();
	await ui.waitForFrame(
		(s) => s.includes('This workspace') && s.includes('Top tools'),
	);
	expect(scopes).toEqual(['session', 'workspace']);
});

const original_greet =
	'export function greet(name: string) {\n\treturn "Hello";\n}\n';

async function fix_greeting(
	ui: Awaited<ReturnType<typeof mount>>,
	chat: Conversation,
) {
	await ui.waitForFrame((s) => s.includes('SVARNESS'));
	await ui.mockInput.typeText('fix the greeting');
	ui.mockInput.pressEnter();

	return ui.waitForFrame(
		(s) => s.includes('Updated greet.ts') && chat.phase === 'idle',
	);
}

test('/undo restores the file, marks the change Reverted and shows a notice', () =>
	with_demo(async (ui, chat, cwd) => {
		await fix_greeting(ui, chat);
		expect(await readFile(join(cwd, 'greet.ts'), 'utf8')).not.toBe(
			original_greet,
		);
		await ui.mockInput.typeText('/undo');
		ui.mockInput.pressEnter();

		const frame = await ui.waitForFrame(
			(s) => s.includes('Reverted 1 change') && chat.phase === 'idle',
		);

		expect(await readFile(join(cwd, 'greet.ts'), 'utf8')).toBe(
			original_greet,
		);
		expect(frame).toContain('Reverted greet.ts');
		expect(frame).not.toContain('Edited greet.ts');
		await ui.mockInput.typeText('/undo');
		ui.mockInput.pressEnter();
		await ui.waitForFrame((s) => s.includes('Nothing to undo.'));
	}));

test('Ctrl+Z undoes only while the composer is empty', () =>
	with_demo(async (ui, chat, cwd) => {
		await fix_greeting(ui, chat);
		const file = join(cwd, 'greet.ts');
		const edited = await readFile(file, 'utf8');
		await ui.mockInput.typeText('draft');
		await frame_with(ui, 'draft');
		ui.mockInput.pressKey('z', { ctrl: true });

		for (let i = 0; i < 5; i++) ui.mockInput.pressBackspace();
		await ui.waitForFrame(
			(s) => !s.includes('draft') && chat.phase === 'idle',
		);
		expect(await readFile(file, 'utf8')).toBe(edited);
		ui.mockInput.pressKey('z', { ctrl: true });
		await ui.waitForFrame((s) => s.includes('Reverted 1 change'));
		expect(await readFile(file, 'utf8')).toBe(original_greet);
	}));

test('/rewind lists turns newest first and puts the chosen message back in the composer', () =>
	with_demo(async (ui, chat, cwd) => {
		await fix_greeting(ui, chat);
		await ui.mockInput.typeText('hello');
		ui.mockInput.pressEnter();
		await until(
			() => chat.messages.length === 4 && chat.phase === 'idle',
		);
		await ui.mockInput.typeText('/rewind');
		ui.mockInput.pressEnter();

		const panel = await ui.waitForFrame(
			(s) => s.includes('Rewind') && s.includes('Branch from here'),
		);

		expect(panel.indexOf('hello')).toBeLessThan(
			panel.indexOf('fix the greeting'),
		);
		expect(panel).toContain('no file changes');
		expect(panel).toContain('greet.ts');
		ui.mockInput.pressArrow('down');
		ui.mockInput.pressKey('c');
		await ui.waitForFrame((s) => s.includes('Rewound to turn 1'));
		expect(chat.messages).toEqual([]);
		expect(await readFile(join(cwd, 'greet.ts'), 'utf8')).not.toBe(
			original_greet,
		);

		const frame = await ui.waitForFrame((s) =>
			s.includes('fix the greeting'),
		);

		expect(frame).toContain('fix the greeting');
	}));

test('rewinding with files reverts the edit, and Esc Esc opens the panel', () => {
	return with_demo(
		async (ui, chat, cwd) => {
			await fix_greeting(ui, chat);
			ui.mockInput.pressEscape();
			ui.mockInput.pressEscape();
			await ui.waitForFrame((s) => s.includes('Branch from here'));
			ui.mockInput.pressEnter();
			await ui.waitForFrame((s) => s.includes('Reverted 1 change'));
			expect(chat.messages).toEqual([]);
			expect(await readFile(join(cwd, 'greet.ts'), 'utf8')).toBe(
				original_greet,
			);
		},
		24,
		undefined,
		() => 1_000,
	);
});

test.each([
	{ turn: 1, earlier: [], kept: [] },
	{ turn: 2, earlier: ['intro'], kept: ['intro', 'ok'] },
])(
	'branching at turn $turn restores the draft and leaves the parent intact',
	async ({ turn, earlier, kept }) => {
		const { chat, history, services, ui, keys, submit } =
			await history_app();

		const { workspace } = services;
		const parent = services.current_session();

		for (const text of earlier) await chat.send(text);
		await chat.send('question');
		services.rename_session('Original');
		await submit('/rewind');
		await frame_with(ui, 'Branch from here');
		keys.pressKey('b');
		await frame_with(ui, `Branched from turn ${turn}`);
		expect(services.current_session()).not.toBe(parent);
		expect(chat.messages.map((m) => m.text)).toEqual(kept);

		await submit(' revised');
		await until(
			() =>
				chat.phase === 'idle' && chat.messages.length > kept.length,
		);
		expect(chat.messages.map((m) => m.text)).toEqual([
			...kept,
			'question revised',
			'ok',
		]);
		expect(
			history.load(workspace, parent)?.map((m) => m.text),
		).toEqual([...kept, 'question', 'ok']);

		services.rename_session('Try again');
		history.save(workspace, 'other', [
			{ role: 'user', text: 'Other' },
		]);
		await submit('/history');
		const list = await frame_with(ui, 'Workspace history');
		const label = `Try again (from turn ${turn})`;
		expect(list).toMatch(/› Other.*Original.*↳ Try again/s);
		expect(list).toContain(`↳ ${label}`);
		expect(
			list.split('\n').filter((line) => line.includes(' • current')),
		).toEqual([expect.stringContaining(label)]);

		await keys.typeText('revised');
		const filtered = await frame_with(ui, `› ${label}`);
		expect(filtered).not.toContain('Original');
	},
);

test('the undo notice names skipped and failed files', () => {
	expect(
		revert_text({ reverted: 2, stale: ['greet.ts'], failed: [] }),
	).toBe('Reverted 2 changes; 1 skipped: greet.ts changed since');
	expect(
		revert_text({ reverted: 0, stale: [], failed: ['a.ts'] }),
	).toBe('Nothing reverted; 1 failed: a.ts');
});

test('/watch, /widgets and /unwatch manage a widget outside any reply', () =>
	with_demo(async (ui, chat) => {
		await ui.waitForFrame((s) => s.includes('SVARNESS'));
		await ui.mockInput.typeText('/watch file greet.ts');
		ui.mockInput.pressEnter();

		const frame = await ui.waitForFrame((s) =>
			s.includes('live  file greet.ts'),
		);

		expect(frame).toContain('Watching file path=greet.ts (widget #1');
		expect(chat.messages).toEqual([]);
		await until(() => chat.widgets[0]?.value.status === 'ok');
		await ui.mockInput.typeText('/widgets');
		ui.mockInput.pressEnter();
		await ui.waitForFrame((s) =>
			s.includes('#1 file path=greet.ts: ok'),
		);
		await ui.mockInput.typeText('/unwatch 1');
		ui.mockInput.pressEnter();

		const gone = await ui.waitForFrame((s) =>
			s.includes('Stopped widget 1.'),
		);

		expect(gone).not.toContain('live  file');
		expect(chat.widgets).toEqual([]);
		await ui.mockInput.typeText('/watch shell ls');
		ui.mockInput.pressEnter();
		await ui.waitForFrame((s) =>
			s.includes('Usage: /watch <source>'),
		);
	}, 40));

test('the guided tour runs end to end, step by step', async () => {
	let chat!: Conversation;

	const totals = (scope: 'session' | 'workspace') => {
		const telemetry = chat.messages.flatMap((m) => m.telemetry ?? []);
		const requests = telemetry.flatMap((t) => t.requests);

		return {
			totals: {
				turns: chat.messages.filter((m) => m.role === 'user').length,
				requests: requests.length,
				tools: telemetry.flatMap((t) => t.tools).length,
				tool_errors: 0,
				input_tokens: requests.reduce(
					(n, r) => n + r.input_tokens,
					0,
				),
				output_tokens: requests.reduce(
					(n, r) => n + r.output_tokens,
					0,
				),
				cache_read_tokens: 0,
				cost_usd: 0,
				duration_ms: 1000,
			},
			tools: [],
			scope,
		};
	};

	await with_demo(
		async (ui, c, cwd) => {
			chat = c;
			const keys = ui.mockInput;

			const file = (name: string) =>
				readFile(join(cwd, name), 'utf8');

			let sent = 0;

			async function ask(text?: string) {
				if (text) await keys.typeText(text);
				keys.pressEnter();
				sent++;
				await until(() => chat.messages.length === sent * 2);
			}

			async function settled(text: string) {
				await until(() => chat.phase === 'idle', 20_000);
				const frame = await frame_with(ui, text, 20_000);
				expect(frame).not.toContain('⚠');

				return frame;
			}

			const welcome = await ui.waitForFrame((s) =>
				s.includes('Welcome to the offline tour'),
			);

			if (process.env.PRINT_WELCOME_FRAME) console.log(welcome);

			for (const value of ['Markdown and components', 'Real models'])
				expect(welcome).toContain(value);

			await ask('1');
			let frame = await settled('Next: step 2, Live widget');
			expect(frame).toContain('This session');
			await frame_with(ui, 'Tab take suggestion');
			keys.pressKey('\x1b[5~');
			await frame_with(ui, 'Tests per package');

			keys.pressKey('\t');
			await frame_with(ui, 'watch the greeting');
			await ask();
			frame = await settled('Next: step 3, Pinned widgets');
			expect(frame).toContain('live  file greet.ts');
			expect(chat.widgets.map((w) => w.source)).toEqual(
				which.sync('git', { nothrow: true })
					? ['file', 'git_status']
					: ['file'],
			);

			if (which.sync('git', { nothrow: true }))
				expect(frame).toContain('branch main • clean');

			await ask('next');
			await settled('Next: step 4, Thinking');
			expect(chat.pinned.map((w) => w.args.path)).toEqual([
				'README.md',
				'greet.test.ts',
			]);

			await ask('next');
			frame = await settled('Next: step 5, Edit a file');
			expect(chat.messages.at(-1)!.thinking?.text).toContain(
				'Thinking block',
			);

			await ask('next');
			await until(
				() =>
					chat.phase === 'idle' &&
					chat.widgets[0].value.text.includes('Hello, ${name}!'),
				20_000,
			);
			frame = await settled('Next: step 6, Undo, rewind and branch');
			expect(frame).toContain('› Edited greet.ts');
			keys.pressKey('t', { ctrl: true });
			await ui.waitForFrame((s) =>
				/⌄ Edited greet\.ts.*return `Hello, \$\{name\}!`;/s.test(s),
			);

			const original = 'return "Hello";';
			expect(await file('greet.ts')).toContain('Hello, ${name}!');

			await ask('next');
			frame = await settled('Next: step 7, Images');
			expect(frame).toContain('I can undo step 5 for you');
			await keys.typeText('/undo');
			keys.pressEnter();
			await frame_with(ui, 'Reverted 1 change');
			expect(await file('greet.ts')).toContain(original);
			await until(() => chat.phase === 'idle');

			await ask('next');
			frame = await settled('Next: step 8, Context sidecar');
			expect(frame).toContain('images/sample.png');

			await ask('next');
			frame = await settled('Next: step 9, Model-written view');
			expect(frame).toContain('Stored as source');
			expect(frame).toContain('1337');

			await ask('next');
			frame = await settled('Next: step 10, Shell commands');
			expect(frame).toMatch(/Step 9 of \d+: Model-written view/);
			expect(chat.messages.at(-1)!.views?.[0]?.name).toBe(
				'workspace-files',
			);
			expect(frame).toContain('files under 100 lines');
			expect(frame).toContain('CHANGELOG.md');

			await ask('next');
			frame = await settled('Shell commands is not available');
			expect(frame).toMatch(/Step 10 of \d+: Shell commands/);
			expect(frame).toContain('step 11, Usage');

			await ask('next');
			frame = await settled('Next: step 12, Real models');
			expect(frame).toContain('This workspace');

			await ask('next');
			frame = await settled('That was the last step.');

			for (const hint of ['/login', '/model', 'Thinking', 'Ctrl+C'])
				expect(frame).toContain(hint);

			const replies = chat.messages.filter(
				(m) => m.role === 'assistant',
			);

			expect(
				replies.every((m) => (m.telemetry?.requests.length ?? 0) > 0),
			).toBe(true);
		},
		60,
		services({ usage: totals }),
	);
	expect(chat.widgets.every((w) => !w.live)).toBe(true);
}, 90_000);

test('a widget in a resumed session renders its last value as ended', async () => {
	const chat = new Conversation({ model: answer });
	chat.restore([
		{ role: 'user', text: 'watch' },
		{
			role: 'assistant',
			text: 'Pinned.\n\n::widget(id=1)\n\n::widget(id=9)\n',
			widgets: [
				{
					id: 1,
					source: 'git_status',
					args: {},
					value: {
						text: 'On branch main',
						status: 'ok',
						data: {
							branch: 'main',
							entries: [{ status: 'M', path: 'a.ts' }],
						},
					},
					updated_at: 0,
				},
			],
		},
	]);
	const ui = await mount(chat);

	const frame = await ui.waitForFrame((s) => s.includes('ended'));
	expect(frame).toContain('● ended  git_status • last value');
	expect(frame).toContain('branch main');
	expect(frame).toContain('M  a.ts');
	expect(frame).not.toContain('live');
	expect(frame).not.toContain('::widget');
});

test('↑/↓ in the composer recall earlier prompts, newest first', async () => {
	const chat = new Conversation({ model: answer });

	const ui = await render_app(chat, {
		settings: new Settings(),
		earlier_prompts: () => ['from last session'],
	});

	const keys = ui.mockInput;

	const composer = (frame: string) =>
		frame
			.split('\n')
			.filter((line) => line.includes('│ '))
			.at(-2) ?? '';

	for (const text of ['first prompt', 'second prompt']) {
		await keys.typeText(text);
		keys.pressEnter();
		await until(
			() =>
				chat.phase === 'idle' && chat.messages.at(-1)?.text === 'ok',
		);
	}

	await chat.send_batch([
		{ text: 'team report', delivery: { team: true } },
		{ text: 'typed during reply' },
		{ text: 'room instructions', delivery: { peer: true } },
	]);
	await keys.typeText('draft');

	for (const expected of [
		'typed during reply',
		'second prompt',
		'first prompt',
		'from last session',
	]) {
		keys.pressArrow('up');
		await ui.waitForFrame((s) => composer(s).includes(expected));
	}

	keys.pressArrow('down');
	await ui.waitForFrame((s) => composer(s).includes('first prompt'));
	keys.pressArrow('down');
	keys.pressArrow('down');
	keys.pressArrow('down');
	await ui.waitForFrame((s) => composer(s).includes('draft'));
});

test('Up edits only my queued prompt and leaves incoming mail pending', async () => {
	const chat = new Conversation({ model: answer });

	const ui = await render_app(chat, {
		settings: new Settings(),
		earlier_prompts: () => ['my last prompt'],
	});

	const keys = ui.mockInput;
	chat.queue.add('my queued prompt');

	const mail = chat.queue.add(
		'incoming room post',
		[],
		'steer',
		undefined,
		'peer',
	);

	await frame_with(ui, 'Queued: 2');
	keys.pressArrow('up');
	const frame = await frame_with(ui, 'Queued: 1');
	expect(frame).toContain('│ my queued prompt');
	expect(frame).not.toContain('↑ edit');
	expect(chat.queue.items).toEqual([mail]);

	for (const _ of 'my queued prompt') keys.pressBackspace();
	await frame_with(ui, 'Ask a question');
	keys.pressArrow('up');
	await frame_with(ui, 'my last prompt');
	expect(chat.queue.items).toEqual([mail]);
});

async function image_draft() {
	const { dir, write } = image_files();
	const seen: ReplyInput['messages'][] = [];

	const chat = new Conversation({
		model: {
			async reply({ messages, on_event }) {
				seen.push(messages);
				on_event({ type: 'text', delta: `Reply ${seen.length}` });
			},
		},
	});

	const ui = await mount(chat, { cwd: dir });

	return { ui, keys: ui.mockInput, write, seen };
}

test('Backspace removes a pasted chip; sending renumbers the remaining images in order', async () => {
	const { ui, keys, write, seen } = await image_draft();
	const file = write('Screenshot 1.png');
	write('Screenshot 2.png', png(30, 20));
	await keys.typeText('see ');
	await keys.pasteBracketedText(`'${file}'`);
	await ui.waitForFrame(
		(f) =>
			f.includes('see [Image #1]') &&
			f.includes('[Image #1] Screenshot 1.png • 1 KB'),
	);
	keys.pressBackspace();

	const removed = await ui.waitForFrame(
		(f) => !f.includes('Screenshot 1.png'),
	);

	expect(removed).not.toContain('[Image #1]');

	await keys.pasteBracketedText(`"${file}"`);
	await ui.waitForFrame(
		(f) =>
			f.includes('see [Image #2]') &&
			f.includes('[Image #2] Screenshot 1.png'),
	);
	await keys.typeText(' and Screenshot\\ 2.png');
	keys.pressEnter();
	const shown = await frame_with(ui, 'Reply 1');
	expect(shown).toContain('[Image #1] Screenshot 1.png');
	expect(shown).toContain('[Image #2] Screenshot 2.png');
	expect(seen).toHaveLength(1);
	const sent = seen[0][0];
	expect(sent.text).toBe('see [Image #1] and [Image #2]');
	expect(
		sent.images?.map((i) => [i.name, i.mime, i.bytes, i.data]),
	).toEqual([
		['Screenshot 1.png', 'image/png', 33, png().toString('base64')],
		[
			'Screenshot 2.png',
			'image/png',
			33,
			png(30, 20).toString('base64'),
		],
	]);
});

test.each([48, 120])(
	'Tab completes /watch sources and remaining key= arguments at %i columns',
	async (width) => {
		const thing = (name: string, args: WidgetSource['args']) => ({
			name,
			description: name + ' source',
			args,
			start() {},
		});

		const chat = new Conversation({
			model: answer,
			sources: [
				thing('git_status', {}),
				thing('usage', {
					scope: { type: 'string', description: 'Which totals' },
					label: { type: 'string', description: 'Title' },
				}),
			],
		});

		const ui = await mount(chat, { width });
		const keys = ui.mockInput;

		await keys.typeText('/watch u');
		await frame_with(ui, '› usage');
		keys.pressTab();
		await frame_with(ui, '› scope=');
		keys.pressTab();
		await ui.waitForFrame(
			(s) => s.includes('/watch usage scope=') && !s.includes('› '),
		);
		await keys.typeText('"my repo"  l');
		await frame_with(ui, '› label=');
		keys.pressTab();
		await frame_with(ui, '/watch usage scope="my repo"  label=');
	},
);

test('rewinding restores the attached images so the draft can be sent again', async () => {
	const { ui, keys, write, seen } = await image_draft();
	await keys.typeText('look ');
	await keys.pasteBracketedText(write('shot.png'));
	await frame_with(ui, '[Image #1] shot.png');
	keys.pressEnter();
	await frame_with(ui, 'Reply 1');
	await keys.typeText('/rewind');
	keys.pressEnter();
	await frame_with(ui, 'Branch from here');
	keys.pressKey('c');
	await frame_with(ui, 'Rewound to turn 1');
	const frame = await frame_with(ui, '[Image #1] shot.png');
	expect(frame).toContain('look [Image #1]');
	keys.pressEnter();
	await frame_with(ui, 'Reply 2');
	expect(seen[0][0].text).toBe('look [Image #1]');
	expect(seen[0][0].images).toHaveLength(1);
	expect(seen[1]).toEqual(seen[0]);
});

test('jumps ease over the last screen, land on the end and give way to the next jump', async () => {
	const chat = new Conversation({ model: answer });
	const settings = new Settings();

	const welcome = Array.from(
		{ length: 400 },
		(_, i) => `- Line ${i}`,
	).join('\n');

	const ui = await mount(chat, { settings, welcome });

	const first = (frame: string) =>
		Number(/Line (\d+)/.exec(frame)?.[1]);

	const press = (key: string) => ui.mockInput.pressKey(key);
	const end = first(await frame_with(ui, 'Line 399'));

	press('\x1b[1;5H');
	await ui.waitForFrame((s) => first(s) === 0);

	const seen: number[] = [];
	press('\x1b[1;5F');

	for (let i = 0; i < 40 && seen.at(-1) !== end; i++) {
		await ui.renderOnce();
		seen.push(first(ui.captureCharFrame()));
	}

	const moving = seen.filter((line) => line > 0 && line < end);
	expect(seen.at(-1)).toBe(end);
	expect(new Set(moving).size).toBeGreaterThan(2);
	expect(Math.min(...moving)).toBeGreaterThan(end - 40);
	expect(moving).toEqual(moving.toSorted((a, b) => a - b));

	press('\x1b[1;5H');
	await ui.renderOnce();
	press('\x1b[1;5F');
	await ui.waitForFrame((s) => first(s) === end);
	await ui.renderOnce();
	expect(first(ui.captureCharFrame())).toBe(end);

	settings.set('reduce_motion', 'on');
	press('\x1b[1;5F');
	await ui.renderOnce();
	expect(first(ui.captureCharFrame())).toBe(end);
	press('\x1b[1;5H');
	await ui.renderOnce();
	expect(ui.captureCharFrame()).toContain('█▛▀▀'); // splash logo
});

test('a path that is not an image stays as typed text', async () => {
	const { ui, keys, write, seen } = await image_draft();
	const file = write('fake.png', 'plain text');
	await keys.typeText('see ');
	await keys.pasteBracketedText(file);
	const frame = await frame_with(ui, 'fake.png');
	expect(frame).not.toContain('[Image #1]');
	keys.pressEnter();
	await frame_with(ui, 'Reply 1');
	expect(seen[0][0].text).toBe(`see ${file}`);
	expect(seen[0][0].images).toBeUndefined();
});

test('the demo reports dimensions for the tour image and a user image', () =>
	with_demo(async (ui, _chat, cwd) => {
		const file = join(cwd, 'shot.png');
		writeFileSync(file, png(640, 480));
		const sample = join(cwd, 'images/sample.png');
		await ui.mockInput.typeText(`compare ${sample} and ${file}`);
		ui.mockInput.pressEnter();
		const frame = await frame_with(ui, '640 x 480 pixels');
		expect(frame).toContain('[Image #1] sample.png: image/png');
		expect(frame).toContain('1 x 1 pixels');
		expect(frame).toContain('[Image #2] shot.png: image/png');
	}));

test.each([48, 120])(
	'transcript wheel bursts move in steps unless motion is reduced at %i columns',
	async (width) => {
		const chat = new Conversation({ model: answer });
		const settings = new Settings();

		const welcome = Array.from(
			{ length: 80 },
			(_, i) => `- Line ${i}`,
		).join('\n');

		const ui = await mount(chat, { width, settings, welcome });

		const first = (frame: string) =>
			Number(/Line (\d+)/.exec(frame)?.[1]);

		const burst = async () => {
			for (let i = 0; i < 12; i++)
				await ui.mockMouse.scroll(8, 8, 'up');
		};

		const start = first(await frame_with(ui, 'Line 79'));
		await burst();
		const moving = await ui.waitForFrame((s) => first(s) < start);
		expect(first(moving)).toBeGreaterThan(start - 12);
		await ui.waitForFrame((s) => first(s) === start - 12);

		await burst();
		await ui.mockMouse.scroll(8, 8, 'down');
		await ui.waitForFrame((s) => first(s) === start - 11);

		await burst();
		ui.mockInput.pressKey('\x1b[1;5F');
		await frame_with(ui, 'Line 79');
		await ui.renderOnce();
		expect(first(ui.captureCharFrame())).toBe(start);

		settings.set('reduce_motion', 'on');
		await burst();
		await ui.renderOnce();
		expect(first(ui.captureCharFrame())).toBe(start - 12);
	},
);

test.each([
	[52, 24],
	[120, 22],
])(
	'paging with reduced motion shows every row at %i by %i',
	async (width, height) => {
		const settings = new Settings();
		settings.set('reduce_motion', 'on');
		const prefix = 'x'.repeat(width / 2 - 10);
		const rows = Array.from({ length: 100 }, (_, i) => i);

		const welcome = rows
			.map((i) => `- ${prefix} Row ${i}`)
			.join('\n');

		const ui = await mount(new Conversation({ model: answer }), {
			width,
			height,
			welcome,
			settings,
		});

		await frame_with(ui, 'Row 99');

		async function page(key: string, end: number) {
			const seen = new Set<number>();

			for (let i = 0; i < rows.length; i++) {
				const frame = ui.captureCharFrame();

				for (const match of frame.matchAll(/Row (\d+)/g))
					seen.add(Number(match[1]));

				if (seen.has(end)) break;
				ui.mockInput.pressKey(key);
				await ui.renderOnce();
			}

			expect(rows.filter((n) => !seen.has(n))).toEqual([]);
		}

		await page('\x1b[5~', 0);
		await page('\x1b[6~', 99);
	},
);

test('pages glide a full screen per key and the composer hint is not a button', async () => {
	const welcome = Array.from(
		{ length: 100 },
		(_, i) => `- Row ${i}`,
	).join('\n');

	const ui = await mount(new Conversation({ model: answer }), {
		welcome,
		services: services({ session_name: () => 'Review' }),
	});

	const press = (key: string) => ui.mockInput.pressKey(key);

	const first = (frame: string) =>
		Number(/Row (\d+)/.exec(frame)?.[1]);

	const end = await frame_with(ui, 'Row 99');
	const page = end.match(/Row \d+/g)!.length;
	const hint = '↓ Jump to bottom  Ctrl+End';
	expect(end).not.toContain('Ctrl+End');

	async function move(key: string, target: number) {
		const seen = new Set<number>();
		press(key);

		const frame = await ui.waitForFrame((s) => {
			seen.add(first(s));

			return first(s) === target;
		});

		expect(seen.size).toBeGreaterThan(2);

		return frame;
	}

	press('\x1b[5~');
	const up = await move('\x1b[5~', first(end) - 2 * page);

	const border = up
		.replaceAll('\u00a0', ' ')
		.split('\n')
		.find((line) => line.includes(hint))!;

	expect(border).toMatch(/╭─+.*Ctrl\+End.*Review.*╮/);
	expect(border.indexOf(hint) + hint.length / 2).toBe(
		border.length / 2,
	);
	await click_on(ui, up, 'Ctrl+End');
	await ui.renderOnce();
	expect(first(ui.captureCharFrame())).toBe(first(up));
	await move('\x1b[6~', first(end) - page);
	ui.resize(44, 24);
	await ui.waitForFrame((s) =>
		/╭─+\s↓\sCtrl\+End\s─+\sReview\s─╮/.test(s),
	);
	press('\x1b[1;5F');
	await ui.waitForFrame(
		(s) => s.includes('Row 99') && !s.includes('Ctrl+End'),
	);
});

test.each([40, 120])(
	'a footer action switches between live conversations without mixing drafts at %i columns',
	async (width) => {
		const extensions = offline_extensions();

		const child = new Child(
			{ name: 'reviewer', task: 'look here' },
			{ model: answer },
		);

		onTestFinished(() => child.dispose());
		const send = vi.fn();
		const back = vi.fn();
		const sent = vi.fn();
		await extensions.user.found.register((api) => {
			api.on('user_sent', sent);
			api.register_footer(() => ({
				text: 'Review',
				click() {
					api.ui(extensions.user.found.signal).view_conversation({
						child,
						send,
						back,
						hint: 'Return with Esc',
					});
				},
			}));
		});

		const ui = await mount(new Conversation({ model: answer }), {
			width,
			extensions,
		});

		const open = async () => {
			await click_on(ui, await frame_with(ui, 'Review'), 'Review');
			await frame_with(ui, 'Return with Esc');
		};

		await ui.mockInput.typeText('parent draft');
		await open();
		await ui.mockInput.typeText('child draft');
		await frame_with(ui, 'child draft');
		ui.mockInput.pressEscape();
		await frame_with(ui, 'parent draft');
		expect(back).toHaveBeenCalledOnce();
		await open();
		await frame_with(ui, 'child draft');
		ui.mockInput.pressEnter();
		await until(() => !!send.mock.calls.length);
		expect(send).toHaveBeenCalledWith('child draft');
		expect(sent).not.toHaveBeenCalled();
		ui.mockInput.pressEscape();
		await frame_with(ui, 'parent draft');
		ui.mockInput.pressEnter();
		await until(() => !!sent.mock.calls.length);
		expect(sent).toHaveBeenCalledOnce();
	},
);

async function archive_commands() {
	const extensions = offline_extensions();
	await extensions.user.found.register((api) => {
		api.register_footer(() => ({ text: 'Archive', click() {} }));
		api.register_command({
			name: 'archive',
			description: 'Browse saved agents',
			get_argument_completions(prefix, context) {
				return (context?.saved_conversations() ?? []).flatMap(
					({ name }) =>
						name.startsWith(prefix)
							? [{ id: name, label: name, description: 'ended' }]
							: [],
				);
			},
			run(_, ctx) {
				const child = ctx.ui.saved_conversations()[0];
				const id = child?.id ?? ctx.ui.parent_conversation();

				if (!id) return;
				ctx.after_command(
					() =>
						void ctx.ui.view?.({
							title: 'Archive',
							render(view) {
								return {
									type: 'button',
									label: child?.name ?? 'Back to parent session',
									on_press() {
										ctx.ui.resume_conversation(id);
										view.close();
									},
								};
							},
						}),
				);
			},
		});
	});

	return extensions;
}

for (const width of [40, 120]) {
	test(`Enter on an ended agent resumes its session at ${width} columns`, async () => {
		const chat = new Conversation({ model: answer });
		const resumed: string[] = [];

		const ui = await mount(chat, {
			width,
			extensions: await archive_commands(),
			services: services({
				ended_agents: () => [
					{ name: 'reviewer', id: 'a1', hide: () => true },
				],
				resume_session: (id) => void resumed.push(id),
			}),
		});

		const closed = await ui.waitForFrame((s) =>
			s.includes('Archive'),
		);

		expect(closed).not.toContain('reviewer  ended');
		await ui.mockInput.typeText('/archive r');
		await frame_with(ui, '› reviewer  ended');
		ui.mockInput.pressEscape();
		await ui.waitForFrame((s) => !s.includes('› reviewer'));
		expect(resumed).toEqual([]);
		ui.mockInput.pressEnter();

		await frame_with(ui, '› reviewer');
		ui.mockInput.pressEnter();
		await until(() => resumed.length > 0);
		expect(resumed).toEqual(['a1']);
	});
}

test('a resumed agent shows its name on the composer and returns to its parent only on Enter', async () => {
	const chat = new Conversation({ model: answer });
	const resumed: string[] = [];

	const ui = await mount(chat, {
		extensions: await archive_commands(),
		services: services({
			session_name: () => 'Long task title',
			saved_agent_name: () => 'scout',
			agent_parent: () => 'parent',
			resume_session: (id) => void resumed.push(id),
		}),
	});

	const open = async () => {
		await ui.mockInput.typeText('/archive');
		ui.mockInput.pressEnter();
		await frame_with(ui, '› Back to parent session');
	};

	const frame = await frame_with(ui, 'scout');
	expect(frame).not.toContain('Long task title');

	const badge = ui
		.captureSpans()
		.lines.flatMap((line) => line.spans)
		.find((span) => span.text.trim() === 'scout');

	expect(badge?.bg.toInts()).toEqual(
		RGBA.fromHex(themes[0].accent).toInts(),
	);
	await open();
	ui.mockInput.pressEscape();
	await frame_with(ui, 'scout');
	expect(resumed).toEqual([]);
	await open();
	ui.mockInput.pressEnter();
	await until(() => resumed.length > 0);
	expect(resumed).toEqual(['parent']);
});

test('a panel floats over the conversation, and a click outside it is Esc', async () => {
	const chat = new Conversation({ model: answer });
	const ui = await mount(chat, { services: services() });

	await ui.mockInput.typeText('a half-written thought');
	await frame_with(ui, 'a half-written thought');
	ui.mockInput.pressKey('F6');

	const open = await frame_with(ui, themes[1].name);

	expect(open).toContain('a half-written thought');
	await ui.mockMouse.click(0, 0);
	await ui.waitForFrame((frame) => !frame.includes(themes[1].name));
	await ui.mockInput.typeText('!');
	await frame_with(ui, 'a half-written thought!');
});

test('Ctrl+C taken by a composer extension neither clears nor arms quit', async () => {
	const extensions = offline_extensions();
	await extensions.user.found.register((api) => {
		api.on('key', (key, ctx) => {
			if (!key.ctrl || key.name !== 'c') return;
			ctx.composer?.insert('!');

			return true;
		});
	});

	const ui = await mount(new Conversation({ model: answer }), {
		extensions,
	});

	await ui.mockInput.typeText('draft');
	ui.mockInput.pressKey('c', { ctrl: true });
	expect(await frame_with(ui, 'draft!')).not.toContain(
		'Press Ctrl+C again',
	);
});

test('only unconsumed Ctrl+C in a panel arms quit, without clearing the composer', async () => {
	const extensions = offline_extensions();

	const ui = await mount(new Conversation({ model: answer }), {
		extensions,
	});

	const keys = ui.mockInput;
	await keys.typeText('underlying draft');
	let taken = false;

	const done = extensions.user.context(undefined, 'test').ui.view!({
		title: 'Review',
		on_key(key) {
			if (key.ctrl && key.name === 'c' && !taken) {
				taken = true;

				return true;
			}
		},
		render: () => ({
			type: 'text',
			content: taken ? 'Consumed' : 'Review draft',
		}),
	});

	await frame_with(ui, 'Review draft');
	keys.pressKey('c', { ctrl: true });
	await frame_with(ui, 'Consumed');
	keys.pressKey('c', { ctrl: true });
	keys.pressEscape();
	await done;
	expect(await frame_with(ui, 'underlying draft')).toContain(
		'Press Ctrl+C again',
	);
	keys.pressKey('F2');
	await frame_with(ui, 'Settings');
	keys.pressKey('c', { ctrl: true });
	await until(() => ui.renderer.isDestroyed);
});

test('Ctrl+C clears the draft and says to press again; the second press quits', async () => {
	const chat = new Conversation({ model: answer });
	const ui = await mount(chat, { services: services() });

	await ui.mockInput.typeText('a half-written thought');
	await frame_with(ui, 'a half-written thought');
	ui.mockInput.pressKey('c', { ctrl: true });

	const hinted = await frame_with(ui, 'Press Ctrl+C again to quit');

	expect(hinted).not.toContain('a half-written thought');
	expect(ui.renderer.isDestroyed).toBe(false);
	ui.mockInput.pressKey('c', { ctrl: true });
	await until(() => ui.renderer.isDestroyed);
});

test('/reload asks main() to build the app again, reopening this session', async () => {
	const chat = new Conversation({ model: answer });
	const ui = await mount(chat, { services: services() });

	await ui.mockInput.typeText('/reload');
	ui.mockInput.pressEnter();

	let reload: ReturnType<typeof take_reload>;

	await until(() => {
		reload = take_reload();

		return reload !== undefined;
	});

	expect(reload!).toEqual({ session: 'current' });
});
