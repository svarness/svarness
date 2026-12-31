import { Conversation } from '@svarness/core';
import { MarkdownDocument } from '@svarness/markdown';
import { themes } from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { RGBA } from 'opentui-svelte/core';
import { expect, onTestFinished, test } from 'vite-plus/test';
import type { DirectiveData } from '../ui/context.ts';
import TestHost from './test-host.svelte';

const theme = themes[0];
const rgb = (hex: string) => RGBA.fromHex(hex).toInts();

const tidy = (frame: string) =>
	frame
		.split('\n')
		.map((line) => line.trimEnd())
		.join('\n')
		.trimEnd();

async function mount(
	node: MarkdownDocument['root'],
	extra: Record<string, unknown> = {},
	height = 24,
) {
	const ui = await testRender(TestHost, {
		width: 60,
		height,
		props: { node, theme, ...extra },
	});

	onTestFinished(() => ui.dispose());
	await ui.renderOnce();

	return { ui, frame: () => tidy(ui.captureCharFrame()) };
}

async function frame_of(source: string, extra = {}) {
	const { frame } = await mount(
		MarkdownDocument.parse(source).root,
		extra,
	);

	return frame();
}

test('a callout is a labelled box around markdown, coloured by kind', async () => {
	const { ui, frame } = await mount(
		MarkdownDocument.parse(
			':::callout(kind=warning)\nMind the *gap*.\n:::\n',
		).root,
	);

	expect(frame()).toBe('│ Warning\n│ Mind the gap.');

	const label = ui
		.captureSpans()
		.lines.flatMap((l) => l.spans)
		.find((s) => s.text.includes('Warning'));

	expect(label?.fg.toInts()).toEqual(rgb(theme.warning));
});

test('a chart draws bars from a table or a list and counts skipped rows', async () => {
	const table = await frame_of(
		':::chart(type=bar, title=Sales)\n| item | n |\n|---|---|\n| kiwi | 10 |\n| fig | 5 |\n| bad | lots |\n:::\n',
	);

	expect(table).toBe(
		[
			'Sales',
			'kiwi ' + '█'.repeat(20) + ' 10',
			'fig  ' + '█'.repeat(10) + '░'.repeat(10) + ' 5',
			'1 row skipped (not a number)',
		].join('\n'),
	);

	const list = await frame_of(
		':::chart(type=sparkline)\n- a: 1\n- b: 4\n- c: 2\n:::\n',
	);

	expect(list).toBe('▁█▃ 1–4');
});

test('an inline status gains its colour as its arguments finish streaming', async () => {
	const doc = new MarkdownDocument();
	doc.feed('Build :status[Failed](kind=dan');
	const { ui, frame } = await mount(doc.root, { streaming: true });

	doc.feed('ger). Press :key[Enter] to retry.\n');
	doc.finish();
	await ui.renderOnce();
	expect(frame()).toBe('Build Failed. Press Enter to retry.');

	const spans = ui.captureSpans().lines.flatMap((line) => line.spans);

	expect(spans.find((s) => s.text === 'Failed')?.bg.toInts()).toEqual(
		rgb(theme.danger),
	);
});

test('bad inline directives keep their labels; code stays literal', async () => {
	expect(
		await frame_of(
			':status[No](kind=loud) :unknown[what] :file[missing] `:key[X]`',
		),
	).toBe('No what missing :key[X]');
});

test('a chart grows while its body streams', async () => {
	const doc = new MarkdownDocument();
	doc.feed(':::chart(type=bar)\n- a: 4\n- b: ');
	const { ui, frame } = await mount(doc.root, { streaming: true });

	expect(frame()).toBe('a ' + '█'.repeat(20) + ' 4');
	doc.feed('2\n- c: 3');
	await ui.renderOnce();
	expect(frame().split('\n')).toEqual([
		'a ' + '█'.repeat(20) + ' 4',
		'b ' + '█'.repeat(10) + '░'.repeat(10) + ' 2',
		'c ' + '█'.repeat(15) + '░'.repeat(5) + ' 3',
	]);
});

test('a tree draws connectors and styles folders', async () => {
	const { ui, frame } = await mount(
		MarkdownDocument.parse(
			':::tree(title=app)\n- src/\n  - a.ts\n  - lib/\n    - b.ts\n- README\n:::\n',
		).root,
	);

	expect(frame()).toBe(
		[
			'app',
			'├─ src/',
			'│  ├─ a.ts',
			'│  └─ lib/',
			'│     └─ b.ts',
			'└─ README',
		].join('\n'),
	);
	const spans = ui.captureSpans().lines.flatMap((l) => l.spans);
	const src = spans.find((s) => s.text.trim() === 'src/');
	const file = spans.find((s) => s.text.includes('README'));
	expect(src?.attributes).toBe(1);
	expect(src?.fg.toInts()).toEqual(rgb(theme.accent));
	expect(file?.fg.toInts()).toEqual(rgb(theme.text));
});

test('progress shows a bar, clamped, with its label', async () => {
	expect(
		await frame_of('::progress(value=3, max=4, label="Steps")\n'),
	).toBe('Steps  ' + '█'.repeat(15) + '░'.repeat(5) + ' 75%');
	expect(await frame_of('::progress(value=500)\n')).toBe(
		'█'.repeat(20) + ' 100%',
	);
});

test('details start collapsed and toggle on a left click', async () => {
	const { ui, frame } = await mount(
		MarkdownDocument.parse(
			':::details(summary="Full log")\nthe **hidden** text\n:::\n',
		).root,
	);

	expect(frame()).toBe('› Full log');
	await ui.mockMouse.click(3, 0);
	await ui.renderOnce();
	expect(frame()).toBe('⌄ Full log\n│ the hidden text');
	await ui.mockMouse.click(3, 0);
	await ui.renderOnce();
	expect(frame()).toBe('› Full log');
});

test('usage reads the app data from context and again when the revision changes', async () => {
	const chat = new Conversation({
		model: { async reply() {} },
	});

	let reads = 0;

	const data: DirectiveData = {
		usage(scope) {
			reads++;

			return {
				totals: {
					turns: chat.messages.length / 2,
					requests: reads,
					tools: 0,
					tool_errors: 0,
					input_tokens: 1500,
					output_tokens: 20,
					cache_read_tokens: 0,
					cost_usd: 0,
					duration_ms: 2500,
				},
				tools: [{ name: scope, calls: 0, errors: 0, avg_ms: 0 }],
			};
		},
		revision: () => chat.messages.length,
	};

	const { ui, frame } = await mount(
		MarkdownDocument.parse('::usage(scope=workspace)\n').root,
		{ data },
	);

	try {
		expect(frame()).toContain('This workspace: 0 turns  1 request');
		expect(frame()).toContain('1.5k');
		expect(frame()).toContain('2.5s');
		await chat.send('hi');
		await ui.renderOnce();
		expect(frame()).toContain('1 turn  2 requests');

		data.usage = () => {
			throw new Error('Usage history unavailable.');
		};

		await chat.send('again');
		await ui.renderOnce();
		expect(frame()).toBe('Usage is not available.');
	} finally {
		await ui.dispose();
		chat.dispose();
	}

	expect(await frame_of('::usage(scope=session)\n')).toBe(
		'Usage is not available.',
	);
});

test('invalid arguments, unknown names and the wrong kind warn and keep the body', async () => {
	expect(await frame_of('::progress(value=lots)\n')).toBe(
		'⚠ ::progress: value must be a number, got "lots"',
	);
	expect(await frame_of('::nope(a=1)\n')).toBe(
		'⚠ ::nope: unknown directive',
	);
	expect(
		await frame_of(':::callout(kind=loud)\nstill **shown**\n:::\n'),
	).toContain('⚠ ::callout: kind must be one of');
	expect(
		await frame_of(':::callout(kind=loud)\nstill **shown**\n:::\n'),
	).toContain('still shown');
	expect(await frame_of(':::progress(value=1)\nbody\n:::\n')).toBe(
		'⚠ ::progress: is a leaf directive; write it as ::progress\nbody',
	);
	expect(await frame_of('::key\n')).toContain(
		'write it as :key[Ctrl+P]',
	);
	expect(await frame_of(':::details\nbody\n:::\n')).toContain(
		'missing required argument "summary"',
	);
});

test('the internal directives show only what the reply holds, once, and never warn', async () => {
	const change = {
		path: 'a.ts',
		before: 'one\n',
		after: 'two\n',
		status: 'applied' as const,
	};

	const doc = MarkdownDocument.parse(
		'Before\n\n::change(index=0)\n\nAfter\n\n::check\n\n::change(index=9)\n\n::change\n',
	);

	const owned = new Set(
		doc.root.children
			.filter(
				(c) => typeof c !== 'string' && c.kind === 'directive_leaf',
			)
			.map((c) => (c as { id: number }).id),
	);

	const parts = {
		changes: () => [change],
		check: () => ({ command: 'pnpm test', exitCode: 0, output: '' }),
		diff_lines: () => 12,
		owns: (id: number) => owned.has(id),
	};

	const { frame } = await mount(doc.root, { parts }, 30);

	const text = frame();
	expect(text).toContain('Before');
	expect(text).toContain('Edited a.ts');
	expect(text).toContain('+ two');
	expect(text.indexOf('Before')).toBeLessThan(text.indexOf('Edited'));
	expect(text.indexOf('Edited')).toBeLessThan(text.indexOf('After'));
	expect(text.indexOf('After')).toBeLessThan(
		text.indexOf('Check passed'),
	);
	expect(text).not.toContain('⚠');

	expect(await frame_of('::change(index=0)\n\n::check\n')).toBe('');
});

test('a skill marker shows which skill was loaded', async () => {
	const text = await frame_of('::skill(name="release")\n');
	expect(text).toContain('Skill loaded');
	expect(text).toContain('release');
	expect(text).not.toContain('⚠');
});

const sample = [
	'Build :status[Passed](kind=success). Press :key[Ctrl+P].',
	'',
	':::callout(kind=tip)',
	'Run the *tests* first.',
	':::',
	'',
	':::chart(type=bar, title="Tests per package")',
	'| package | tests |',
	'|---|---|',
	'| core | 14 |',
	'| history | 8 |',
	'| model | 21 |',
	':::',
	'',
	':::tree(title=src)',
	'- lib/',
	'  - util.ts',
	'- main.ts',
	':::',
	'',
	'::progress(value=3, max=5, label="Steps done")',
	'',
	':::details(summary="Full log")',
	'The long text.',
	':::',
	'',
	'::usage(scope=session)',
].join('\n');

const totals = {
	turns: 2,
	requests: 3,
	tools: 4,
	tool_errors: 0,
	input_tokens: 12_000,
	output_tokens: 800,
	cache_read_tokens: 0,
	cost_usd: 0.0123,
	duration_ms: 4200,
};

test('every directive renders in all four themes', async () => {
	expect(themes.length).toBe(4);

	for (const t of themes) {
		const { ui } = await mount(
			MarkdownDocument.parse(sample).root,
			{
				theme: t,
				data: {
					usage: () => ({
						totals,
						tools: [],
					}),
				},
			},
			40,
		);

		const text = tidy(ui.captureCharFrame());

		const spans = ui
			.captureSpans()
			.lines.flatMap((line) => line.spans);

		const background = (label: string) =>
			spans.find((span) => span.text === label)?.bg.toInts();

		expect(background('Passed')).toEqual(rgb(t.success));
		expect(background('Ctrl+P')).toEqual(rgb(t.surface));

		for (const word of [
			'Build Passed. Press Ctrl+P.',
			'Tip',
			'Tests per package',
			'└─ main.ts',
			'60%',
			'› Full log',
			'This session',
		])
			expect(text).toContain(word);
	}
});

test('a change restored without its diff says so', async () => {
	const parts = {
		changes: () => [
			{
				path: 'big.ts',
				before: '',
				after: '',
				status: 'applied' as const,
				omitted: true,
			},
		],
		check: () => undefined,
		diff_lines: () => 12,
		owns: () => true,
	};

	const text = await frame_of('::change(index=0)\n', { parts });
	expect(text).toContain('Edited big.ts');
	expect(text).toContain('diff not saved');
	expect(text).not.toContain('+0');
});

test('a command shows its status, command and the end of its output; one saved while it waited for review is labelled', async () => {
	const run = {
		command: 'pnpm test',
		cwd: '/work',
		status: 'done' as const,
		exit_code: 1,
		output: Array.from(
			{ length: 20 },
			(_, i) => `line ${i + 1}`,
		).join('\n'),
		started_at: 1000,
		ended_at: 3500,
	};

	const parts = (status: 'done' | 'pending' | 'running') => ({
		changes: () => undefined,
		command: () => ({ ...run, status }),
		check: () => undefined,
		diff_lines: () => 6,
		owns: () => true,
	});

	const done = await frame_of('::command(index=0)\n', {
		parts: parts('done'),
	});

	expect(done).toContain('Failed $ pnpm test  exit 1  2.5s');
	expect(done).toContain('… 14 earlier lines');
	expect(done).toContain('line 20');
	expect(done).not.toContain('line 14\n');

	expect(
		await frame_of('::command(index=0)\n', {
			parts: parts('running'),
		}),
	).toContain('Running $ pnpm test');
	expect(
		await frame_of('::command(index=0)\n', {
			parts: parts('pending'),
		}),
	).toContain('Awaiting review $ pnpm test');
});

test('callout and chart directives render in the transcript', async () => {
	expect(
		await frame_of(
			[
				':::callout(kind=warning)',
				'Mind the *gap*.',
				':::',
				'',
				':::chart(type=bar, title=Sales)',
				'| item | n |',
				'|---|---|',
				'| kiwi | 10 |',
				'| fig | 5 |',
				'| bad | lots |',
				':::',
				'',
				':::chart(type=sparkline)',
				'- a: 1',
				'- b: 4',
				'- c: 2',
				':::',
				'',
			].join('\n'),
		),
	).toBe(
		[
			'│ Warning',
			'│ Mind the gap.',
			'',
			'Sales',
			'kiwi ████████████████████ 10',
			'fig  ██████████░░░░░░░░░░ 5',
			'1 row skipped (not a number)',
			'',
			'▁█▃ 1–4',
		].join('\n'),
	);
});

test('tree, progress, usage and details directives render expected frames', async () => {
	const source = [
		':::tree(title=src)',
		'- lib/',
		'  - util.ts',
		'- main.ts',
		':::',
		'',
		'::progress(value=3, max=5, label="Steps done")',
		'',
		'::usage(scope=workspace)',
		'',
		'Details:',
		'',
		':::details(summary="Full log")',
		'The **long** text.',
		':::',
	].join('\n');

	const top = [
		'src',
		'├─ lib/',
		'│  └─ util.ts',
		'└─ main.ts',
		'',
		'Steps done  ' + '█'.repeat(12) + '░'.repeat(8) + ' 60%',
		'',
		'This workspace: 2 turns  3 requests  4 tool calls  │  ↑12k',
		'↓800  │  $0.01  4.2s',
		'',
		'Details:',
		'',
	];

	const { ui, frame } = await mount(
		MarkdownDocument.parse(source).root,
		{ data: { usage: () => ({ totals, tools: [] }) } },
		20,
	);

	expect(frame()).toBe([...top, '› Full log'].join('\n'));
	await ui.mockMouse.click(3, top.length);
	await ui.renderOnce();
	expect(frame()).toBe(
		[...top, '⌄ Full log', '│ The long text.'].join('\n'),
	);
});
