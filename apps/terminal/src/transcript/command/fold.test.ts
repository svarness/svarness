import { Conversation } from '@svarness/core';
import type { ChatModel } from '@svarness/domain';
import { themes } from '@svarness/presentation';
import { RGBA } from 'opentui-svelte/core';
import { expect, test } from 'vite-plus/test';
import { click_on, render_transcript } from '../test-transcript.ts';

const lines = (count: number) =>
	Array.from({ length: count }, (_, i) => `row ${i + 1}`).join('\n') +
	'\n';

type Fake = {
	output: string;
	exit_code: number;
	hold?: Promise<void>;
};

function commands(
	fakes: Record<string, Fake>,
	width = 90,
	activity: 'compact' | 'expanded' = 'expanded',
) {
	const model: ChatModel = {
		async reply({ on_event, on_command }) {
			for (const command of Object.keys(fakes))
				await on_command!({ command, timeout_seconds: 5 });
			on_event({ type: 'text', delta: 'Done.' });
		},
	};

	const chat = new Conversation({
		model,
		shell: {
			cwd: '/work',
			async run(command, { on_output }) {
				const { output, exit_code, hold } = fakes[command];
				on_output(output);
				await hold;

				return { exit_code, timed_out: false, output, omitted: 0 };
			},
		},
	});

	return render_transcript({ chat, width, activity });
}

async function ask(ui: Awaited<ReturnType<typeof commands>>) {
	await ui.frame('SVARNESS');
	await ui.mockInput.typeText('go');
	ui.mockInput.pressEnter();
}

test.each([44, 110])(
	'compact activity expands in order and keeps errors visible at %i columns',
	async (width) => {
		await using ui = await commands(
			{
				first: { output: 'one\n', exit_code: 0 },
				bad: { output: 'boom\n', exit_code: 1 },
				last: { output: 'two\n', exit_code: 0 },
			},
			width,
			'compact',
		);

		await ask(ui);

		const closed = await ui.frame('Done.');
		expect(closed).toMatch(
			/› Ran \$ first.*⌄ Failed \$ bad.*boom.*› Ran \$ last/s,
		);
		expect(closed).not.toMatch(/\bone\b/);
		await click_on(ui, closed, 'Ran $ first');
		const details = await ui.frame('⌄ Ran $ first');
		expect(details).toContain('one');
		expect(details).not.toContain('two');
		ui.ctrl('o');
		const output = await ui.frame('⌄ Ran $ last');
		expect(output).toContain('two');
		expect(output).toContain('boom');
		expect(output).toContain('one');
	},
);

test.each([
	[44, 'compact'],
	[110, 'expanded'],
] as const)(
	'failed edits start open and fold their error and diff together at %i columns (%s)',
	async (width, activity) => {
		await using ui = await render_transcript({
			width,
			activity,
			messages: [
				{
					role: 'assistant',
					text: '::change(index=0)\n\n::change(index=1)',
					changes: ['first', 'second'].map((name) => ({
						path: name + '.ts',
						before: 'old\n',
						after: name + ' replacement\n',
						status: 'failed',
						error: 'Cannot write ' + name,
					})),
				},
			],
		});

		const open = await ui.frame('second replacement');
		expect(open).toContain('⌄ Failed first.ts');
		expect(open).toContain('Cannot write first');
		await click_on(ui, open, 'Failed first.ts');
		const closed = await ui.gone('first replacement');
		expect(closed).toContain('› Failed first.ts');
		expect(closed).not.toContain('Cannot write first');
		expect(closed).toContain('second replacement');
		await click_on(ui, closed, 'Failed first.ts');
		const reopened = await ui.frame('first replacement');
		expect(reopened).toContain('Cannot write first');
		await click_on(ui, reopened, 'first replacement');
		await ui.gone('first replacement');
	},
);

test.each([44, 110])(
	'commands and edits keep their order and separate shortcuts at %i columns',
	async (width) => {
		await using ui = await render_transcript({
			width,
			messages: [
				{
					role: 'assistant',
					text: '::command(index=0)\n\nChecking.\n\n::change(index=0)',
					commands: [
						{
							command: 'codemode',
							tool: 'codemode',
							cwd: '',
							status: 'done',
							exit_code: 0,
							output: 'found file',
						},
					],
					changes: [
						{
							path: 'a.ts',
							before: 'old\n',
							after: 'replacement\n',
							status: 'applied',
						},
					],
				},
			],
		});

		const closed = await ui.frame('Edited a.ts');
		expect(closed).toMatch(
			/› Ran codemode   \^O.*Checking\..*› Edited a.ts \+1 −1/s,
		);
		await click_on(ui, closed, 'Edited a.ts');
		const expanded = await ui.frame('replacement');
		expect(expanded).not.toContain('found file');
		await click_on(ui, expanded, 'replacement');
		await ui.gone('replacement');
		ui.ctrl('o');
		expect(await ui.frame('found file')).toContain('› Edited a.ts');
		ui.ctrl('t');
		expect(await ui.frame('replacement')).toContain('found file');
	},
);

test.each([44, 110])(
	'adjacent commands open in place without moving the header at %i columns',
	async (width) => {
		await using ui = await render_transcript({
			width,
			height: 28,
			activity: 'compact',
			messages: [
				{ role: 'assistant', text: lines(36) },
				{
					role: 'assistant',
					text: 'Intro\n\n::command(index=0)\n\n::command(index=1)\n\nAfter\n\n::command(index=2)\n\nDone.',
					commands: ['first', 'second', 'third'].map((command) => ({
						command,
						cwd: '.',
						status: 'done',
						exit_code: 0,
						output: 'ok',
					})),
				},
			],
		});

		const header = 'Ran $ second';

		const row = (frame: string) =>
			frame.split('\n').findIndex((line) => line.includes(header));

		const before = await ui.frame('Done.');
		expect(before).toMatch(/Intro.*first.*second.*After.*third/s);
		await click_on(ui, before, header);
		const opened = await ui.frame('Output (1 line)');
		expect(row(opened)).toBe(row(before));
		expect(opened).toContain('› Ran $ first');
		await click_on(ui, opened, header);
		expect(row(await ui.gone('Output (1 line)'))).toBe(row(before));
	},
);

test('a finished command is one collapsed line; click and Ctrl+O open and close it', async () => {
	await using ui = await commands({
		ls: { output: lines(30), exit_code: 0 },
	});

	await ask(ui);

	const header = '› Ran $ ls  exit 0';
	const closed = await ui.frame(header);
	expect(closed).not.toContain('row 30');

	await click_on(ui, closed, header);
	const opening = await ui.frame('Output (30 lines)');
	expect(opening).not.toContain('row 30');
	const open = await ui.frame('row 30');
	expect(open).toContain('⌄ Ran $ ls');
	expect(open).toContain('earlier lines');

	await click_on(ui, open, '⌄ Ran');
	await ui.frame(header);
	ui.ctrl('o');
	await ui.frame('row 30');
	ui.ctrl('o');
	const again = await ui.gone('Output (30 lines)');
	expect(again).toContain(header);
	expect(again).not.toContain('row 30');
});

test.each([44, 110])(
	'failed shell output keeps ANSI colours across folded lines at %i columns',
	async (width) => {
		const output = `\x1b[31m${lines(14)}1 failed\x1b[39m | \x1b[32m64 passed\x1b[39m\n`;

		await using ui = await commands(
			{ test: { output, exit_code: 1 } },
			width,
		);

		await ask(ui);
		const open = await ui.frame('64 passed');
		expect(open).toContain('earlier lines');
		expect(open).toContain('1 failed | 64 passed');
		expect(open).not.toContain('[39m');

		const spans = ui
			.captureSpans()
			.lines.flatMap((line) => line.spans);

		const colour = (text: string) =>
			spans.find((s) => s.text.trim() === text)?.fg.toInts();

		expect(colour('1 failed')).toEqual(
			RGBA.fromHex(themes[0].danger).toInts(),
		);
		expect(colour('64 passed')).toEqual(
			RGBA.fromHex(themes[0].success).toInts(),
		);
	},
);

test('drag selects a failure; click its output to close, header to reopen, Ctrl+O to close', async () => {
	await using ui = await commands({
		make: { output: 'compiling\nerror: boom\n', exit_code: 2 },
	});

	await ask(ui);

	const open = await ui.frame('error: boom');
	expect(open).toContain('Failed $ make  exit 2');
	expect(open).toContain('Output (2 lines)');

	const rows = open.split('\n');
	const y = rows.findIndex((line) => line.includes('error: boom'));
	const x = rows[y].indexOf('error');
	let copied = '';
	ui.renderer.copyToClipboardOSC52 = (text) => {
		copied = text;

		return true;
	};

	await ui.mockMouse.drag(x, y, x + 5, y);
	// The clipboard write finishes after the drag does.
	await expect.poll(() => copied).toContain('error');
	await click_on(ui, await ui.frame('error: boom'), 'boom');
	await click_on(ui, await ui.gone('error: boom'), 'Failed $ make');
	await ui.frame('error: boom');
	ui.ctrl('o');
	await ui.gone('error: boom');
});

test.each([44, 110])(
	'live commands stay in the reply at %i columns',
	async (width) => {
		const { promise: hold, resolve: finish } =
			Promise.withResolvers<void>();

		const script = `build; ${'git status; '.repeat(12)}echo last`;

		await using ui = await commands(
			{
				lint: { output: 'ok\n', exit_code: 0 },
				[script]: { output: 'compiling\n', exit_code: 0, hold },
			},
			width,
			'compact',
		);

		try {
			await ask(ui);
			const live = await ui.frame('› Running $ build');
			expect(live).toMatch(
				/› Ran \$ lint.*› Running \$ build[^\n]*…   \^O.*╭[^\n]*Running command… \d+s/s,
			);
			expect(live.match(/build;/g)).toHaveLength(1);
			expect(live).not.toContain('echo last');
			expect(live).not.toContain('Output (live)');
			await click_on(ui, live, '› Running');
			const open = await ui.frame('compiling');
			expect(open).toContain('last');
			ui.ctrl('o');
			await ui.gone('compiling');
			finish();

			const done = await ui.frame('› Ran $ build');

			const row = (frame: string) =>
				frame
					.split('\n')
					.findIndex((line) => line.includes('$ build'));

			expect(row(done)).toBe(row(live));
			expect(done.match(/\$ build/g)).toHaveLength(1);
		} finally {
			finish();
		}
	},
);

test('Ctrl+O keeps a running command open when it fails', async () => {
	await using ui = await render_transcript({ activity: 'expanded' });
	await ui.frame('SVARNESS');
	ui.chat.messages.push({
		role: 'assistant',
		text: '::command(index=0)',
		commands: [
			{
				command: 'build',
				cwd: '.',
				output: 'build error\n',
				status: 'running',
			},
		],
	});
	await ui.frame('› Running $ build');
	ui.ctrl('o');
	await ui.frame('Output (live)');

	const run = ui.chat.messages[0].commands![0];
	run.status = 'done';
	run.exit_code = 1;
	const frame = await ui.frame('Failed $ build');
	expect(frame).toContain('Output (1 line)');
	expect(frame).toContain('build error');
});

test('a running command keeps its output folded through completion', async () => {
	const { promise: hold, resolve: finish } =
		Promise.withResolvers<void>();

	await using ui = await commands({
		build: { output: lines(10), exit_code: 0, hold },
	});

	try {
		await ask(ui);
		const live = await ui.frame('› Running $ build');
		expect(live).not.toContain('Output (live)');
		expect(live).not.toContain('row 10');
		expect(live).not.toContain('earlier lines');
		finish();

		const done = await ui.frame('› Ran $ build  exit 0');
		expect(done).not.toContain('row 10');
	} finally {
		finish();
	}
});

test('a long command keeps whole emoji and leaves room for exit and time', async () => {
	const long = `git diff ${'👩‍💻'.repeat(40)}`;

	await using ui = await commands(
		{ [long]: { output: 'x\n', exit_code: 0 } },
		70,
	);

	await ask(ui);

	const frame = await ui.frame('exit 0');
	const header = frame.split('\n').find((l) => l.includes('Ran $'))!;
	expect(header).toMatch(/git diff (?:👩‍💻)+… {2}exit 0.*s   \^O/);
});

test('only the newest command card names Ctrl+O', async () => {
	await using ui = await commands({
		one: { output: 'a\nb\n', exit_code: 0 },
		two: { output: 'c\n', exit_code: 0 },
	});

	await ask(ui);

	const frame = await ui.frame('Ran $ two');
	expect(frame).toContain('Ran $ one');
	expect(frame).toMatch(/Ran \$ two[^\n]*   \^O/);
	expect(frame.match(/\^O/g)).toHaveLength(1);
});

test.each([44, 110])(
	'codemode shows highlighted JavaScript and JSON at %i columns',
	async (width) => {
		await using ui = await render_transcript({
			width,
			messages: [
				{
					role: 'assistant',
					text: 'Before.\n\n::command(index=0)\n\nAfter.',
					commands: [
						{
							command: 'codemode',
							tool: 'codemode',
							cwd: '',
							status: 'done',
							exit_code: 0,
							script: 'const count = 2;\nreturn { count };',
							output: '{"count":2}',
						},
					],
				},
			],
		});

		const closed = await ui.frame('› Ran codemode');
		expect(closed).not.toContain('return');
		await click_on(ui, closed, 'Ran codemode');
		expect(await ui.frame('javascript')).not.toContain('return');

		const open = await ui.frame('"count":2');

		expect(open).toMatch(
			/Before\..*⌄ Ran codemode.*return .*Output .*"count":2.*After\./s,
		);
		await ui.renderOnce();

		const spans = ui
			.captureSpans()
			.lines.flatMap((line) => line.spans);

		expect(
			spans.find((s) => s.text.trim() === 'return')?.fg.toInts(),
		).toEqual(RGBA.fromHex(themes[0].syntax.keyword).toInts());
		await click_on(ui, open, 'return');
		await ui.gone('"count":2');
		ui.ctrl('o');
		await click_on(ui, await ui.frame('"count":2'), '"count":2');
		await ui.gone('"count":2');
	},
);

test.each([
	[44, 'catalog__lookup', 'catalog__lookup'],
	[44, 'catalog_lookup', 'Find'],
	[110, 'catalog_lookup', 'Find'],
] as const)(
	'tool JSON highlights the last field at %i columns for %s',
	async (width, tool, command) => {
		const output = JSON.stringify({
			query: 'how to profile slow test files',
			count: 42,
		});

		await using ui = await render_transcript({
			width,
			messages: [
				{
					role: 'assistant',
					text: '::command(index=0)',
					commands: [
						{
							command,
							tool,
							cwd: '',
							status: 'done',
							exit_code: 0,
							output,
						},
					],
				},
			],
		});

		await ui.frame(command);
		ui.ctrl('o');
		await ui.frame('42}');
		await ui.renderOnce();

		const count = ui
			.captureSpans()
			.lines.flatMap((line) => line.spans)
			.find((span) => span.text === '42');

		expect(count?.fg.toInts()).toEqual(
			RGBA.fromHex(themes[0].syntax.number).toInts(),
		);
	},
);

async function export_colours(command: string, width: number) {
	await using ui = await commands(
		{
			[command]: {
				output: 'export const answer = 42;\nreturn answer;\n',
				exit_code: 0,
			},
		},
		width,
	);

	await ask(ui);
	await ui.frame('Ran $');
	ui.ctrl('o');
	await ui.frame('export const');
	await ui.renderOnce();

	return ui
		.captureSpans()
		.lines.flatMap((line) => line.spans)
		.filter((s) => s.text.trim() === 'export')
		.map((s) => s.fg.toInts().join());
}

test.each([40, 90])(
	'the output of cat on one file is coloured by its language, and other output stays plain, at %i columns',
	async (width) => {
		const keyword = RGBA.fromHex(themes[0].syntax.keyword)
			.toInts()
			.join();

		expect(await export_colours('cat src/a.ts', width)).toContain(
			keyword,
		);

		expect(
			await export_colours('echo src/a.ts', width),
		).not.toContain(keyword);
	},
);
