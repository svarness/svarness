import { Settings } from '@svarness/app/settings/settings.svelte';
import { open_test_session } from '@svarness/app/test/session';
import { newest_in_reply } from '@svarness/app/widgets/pins';
import type { ChatModel, WidgetSource } from '@svarness/domain';
import { open_settings } from '@svarness/store';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { render_app } from './test/app.ts';
import { click_on } from './transcript/test-transcript.ts';

const note: WidgetSource = {
	name: 'note',
	description: 'A test source.',
	args: {
		text: { type: 'string', required: true, description: 'Text.' },
	},
	start(args, emit) {
		emit({ text: args.text, status: 'ok' });
	},
};

const answer: ChatModel = {
	async reply({ on_event }) {
		on_event({ type: 'text', delta: 'A reply to read.' });
	},
};

async function mount(width: number, model: ChatModel = answer) {
	const s = open_test_session(model);
	onTestFinished(s.close);
	s.sources.push(note);
	const store = open_settings(':memory:');
	const settings = new Settings(store);
	settings.set('reduce_motion', 'on');

	const ui = await render_app(s.chat, {
		width,
		height: 30,
		services: s.session.services,
		settings,
	});

	await ui.waitForFrame((s) => s.includes('SVARNESS'));

	return { chat: s.chat, ui, store };
}

function row(lines: string[], text: string) {
	return lines.findIndex((line) => line.includes(text));
}

async function two_pins(width: number) {
	const { chat, ui } = await mount(width);
	await chat.send('hello');
	chat.watch('note', { text: 'alpha' });
	chat.watch('note', { text: 'bravo' });

	const frame = await ui.waitForFrame(
		(s) =>
			s.includes('text=alpha') &&
			s.includes('text=bravo') &&
			s.includes('A reply to read.'),
	);

	const lines = frame.split('\n');

	return {
		chat,
		ui,
		lines,
		first: row(lines, 'text=alpha'),
		second: row(lines, 'text=bravo'),
		reply: row(lines, 'A reply to read.'),
	};
}

function check_width(frame: string, width: number) {
	const lines = frame.split('\n');

	for (const header of ['Session trace', '● live  note']) {
		const line = lines.find((l) => l.includes(header))!;
		expect(line.length - line.indexOf(header)).toBe(width);
	}
}

async function pin_note_and_trace(model: ChatModel = answer) {
	const { chat, ui, store } = await mount(200, model);
	await chat.send('hello');
	chat.watch('note', { text: 'alpha' });

	const see = (text: string) =>
		ui.waitForFrame((f) => f.includes(text));

	const keys = ui.mockInput;
	await see('text=alpha');
	await keys.typeText('/observability trace');
	keys.pressEnter();
	await see('Session trace: Live');
	keys.pressKey('p', { ctrl: true });
	const frame = await see('Ctrl+X ×');

	return { ui, store, keys, frame, see };
}

test('F2 sets a shared width for pins and trace that survives a narrow resize', async () => {
	const { ui, store, keys, frame, see } = await pin_note_and_trace();
	check_width(frame, 60);
	keys.pressKey('F2');
	await see('Settings');
	await keys.typeText('widget');
	expect(await see('› Widget width')).toContain('‹ 60 cols ›');
	keys.pressArrow('right');
	await see('‹ 72 cols ›');
	keys.pressEscape();
	keys.pressEscape();
	check_width(
		await ui.waitForFrame((f) => !f.includes('Settings')),
		72,
	);

	ui.resize(140, 30);
	await ui.renderOnce();
	check_width(ui.captureCharFrame(), 72);
	ui.resize(110, 30);
	await ui.renderOnce();
	check_width(ui.captureCharFrame(), 42);
	ui.resize(80, 30);
	await ui.renderOnce();
	const strip = ui.captureCharFrame();
	expect(strip).toMatch(
		/A reply to read\..+Session trace.+text=alpha/s,
	);
	ui.resize(200, 30);
	await ui.renderOnce();
	check_width(ui.captureCharFrame(), 72);
	expect(new Settings(store).widget_width).toBe('72');
});

test('a wider diff leaves the trace and widget at their preferred width', async () => {
	const { ui, keys, frame, see } = await pin_note_and_trace({
		async reply({ on_event }) {
			on_event({
				type: 'text',
				delta:
					'```diff\n--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\n+new\n```',
			});
		},
	});

	await click_on(ui, frame, 'Review diff');
	const review = await see('Reply text • patch');
	expect(review.match(/╭─+ Review diff .*?╮/)?.[0]).toHaveLength(110);
	check_width(review, 60);
	keys.pressEscape();
	check_width(
		await ui.waitForFrame((s) => !s.includes('Reply text • patch')),
		60,
	);
});

test('a reply table wraps instead of losing its right edge behind a pin', async () => {
	const { chat, ui } = await mount(110, {
		async reply({ on_event }) {
			on_event({
				type: 'text',
				delta: `| Name | Description |\n|---|---|\n| Alpha | ${'data '.repeat(14)}end |`,
			});
		},
	});

	await chat.send('table');
	await ui.waitForFrame((f) => f.includes('end │'));
	chat.watch('note', { text: 'pinned' });

	const frame = await ui.waitForFrame((f) =>
		f.includes('text=pinned'),
	);

	expect(frame).toMatch(/end +│/);
	expect(frame).toMatch(/└─+┴─+┘/);
});

test('at 110 columns pins stack to the right of the reply', async () => {
	const { lines, first, second, reply } = await two_pins(110);
	const x = lines[first].indexOf('text=alpha');
	expect(x).toBeGreaterThan(
		lines[reply].indexOf('A reply to read.') +
			'A reply to read.'.length,
	);
	expect(lines[second].indexOf('text=bravo')).toBe(x);
	expect(second).toBe(first + 3);
});

test('tall pins scroll above the composer without drawing over it', async () => {
	const { chat, ui } = await mount(140);
	await chat.send('hello');

	for (const label of ['first', 'second']) {
		const text = `${label}\n${'progress\n'.repeat(10)}end of ${label}`;
		chat.watch('note', { text });
	}

	const frame = await ui.waitForFrame((s) =>
		s.includes('end of first'),
	);

	expect(frame.slice(frame.indexOf('╭'))).not.toContain('progress');

	for (let i = 0; i < 8; i++)
		await ui.mockMouse.scroll(132, 8, 'down');

	const scrolled = await ui.waitForFrame((s) =>
		s.includes('end of second'),
	);

	const after = scrolled.split('\n');
	expect(row(after, 'end of second')).toBeLessThan(row(after, '╭'));
});

test('below 110 columns pins sit between the reply and composer and fold after three', async () => {
	const { chat, ui, lines, first, second, reply } =
		await two_pins(109);

	expect(first).toBeGreaterThan(reply);
	expect(second).toBe(first + 1);
	expect(second).toBeLessThan(
		lines.findIndex((l) => l.includes('╭')),
	);

	for (const text of ['c', 'd', 'e']) chat.watch('note', { text });

	const folded = await ui.waitForFrame((s) =>
		s.includes('+2 more pinned'),
	);

	expect(folded).not.toContain('text=alpha');
	expect(folded).not.toContain('text=bravo');
});

test.each([84, 140])(
	'/pin and /unwatch keep one blank row between reply blocks at %i columns',
	async (width) => {
		const { ui } = await mount(width, {
			async reply({ on_event, widgets }) {
				on_event({ type: 'text', delta: 'Look:' });
				await widgets!.watch('note', { text: 'inreply' });
				on_event({ type: 'text', delta: ' done.' });
			},
		});

		await ui.mockInput.typeText('hello');
		ui.mockInput.pressEnter();
		const shown = await ui.waitForFrame((s) => s.includes('inreply'));
		expect(shown).not.toContain('^X unpin');
		const inline = shown.split('\n');
		expect(row(inline, 'live  note')).toBe(row(inline, 'Look:') + 2);
		await ui.mockInput.typeText('/pin 1');
		ui.mockInput.pressEnter();
		await ui.waitForFrame((s) => s.includes('Pinned widget 1.'));

		const moved = await ui.waitForFrame((s) =>
			s.includes('^X unpin'),
		);

		expect(moved.split('live  note')).toHaveLength(2);
		const pinned = moved.split('\n');
		expect(row(pinned, 'done.')).toBe(row(pinned, 'Look:') + 2);
		ui.mockInput.pressKey('a', { ctrl: true });
		await ui.mockInput.typeText('/watch note text=mine');
		ui.mockInput.pressEnter();
		await ui.waitForFrame((s) => s.includes('live  note text=mine'));
		ui.mockInput.pressKey('x', { ctrl: true });

		const remaining = await ui.waitForFrame(
			(s) => !s.includes('live  note text=mine'),
		);

		expect(remaining).toContain('^X unpin');
		expect(remaining).toContain('live  note text=inreply');
		await ui.mockInput.typeText('/unwatch 1');
		ui.mockInput.pressEnter();

		const gone = await ui.waitForFrame((s) =>
			s.includes('Stopped widget 1.'),
		);

		const ended = gone.split('\n');
		expect(row(ended, 'ended  note')).toBe(row(ended, 'Look:') + 2);
		expect(gone).not.toContain('^X unpin');
	},
);

test.each([140, 84])(
	'clicking × stops only the selected pin at %i columns',
	async (width) => {
		const { ui, chat, lines, first } = await two_pins(width);
		const [alpha, bravo] = chat.widgets;
		await ui.mockMouse.click(lines[first].lastIndexOf('×'), first);

		const remaining = await ui.waitForFrame(
			(s) => !s.includes('alpha'),
		);

		expect(remaining).toContain('live  note text=bravo');
		expect(alpha.live).toBe(false);
		expect(chat.widgets).toEqual([bravo]);
	},
);

test('Ctrl+P pins an inline reply widget and Ctrl+X returns it as ended', async () => {
	const { ui } = await mount(120, {
		async reply({ on_event, widgets }) {
			on_event({ type: 'text', delta: 'Watching:' });
			await widgets!.watch('note', { text: 'inline' });
		},
	});

	await ui.mockInput.typeText('hello');
	ui.mockInput.pressEnter();
	await ui.waitForFrame((s) => s.includes('pin ^P'));
	ui.mockInput.pressKey('p', { ctrl: true });
	await ui.waitForFrame((s) => /live  note text=inline.*×/.test(s));
	ui.mockInput.pressKey('x', { ctrl: true });
	await ui.waitForFrame((s) => s.includes('ended  note text=inline'));
});

test('newest_in_reply picks the newest widget that is not pinned', () => {
	expect(
		newest_in_reply([
			{ id: 1, pinned: false },
			{ id: 2, pinned: false },
			{ id: 3, pinned: true },
		]),
	).toBe(2);
	expect(newest_in_reply([{ id: 1, pinned: true }])).toBe(0);
});
