import { command_of } from '@svarness/app/commands/commands';
import { completion_at } from '@svarness/app/commands/completion';
import {
	notice_width,
	observability_notice,
	type ObservabilityServices,
	parse_range,
	table_name,
} from '@svarness/app/commands/observability-command';
import { run_command } from '@svarness/app/commands/run';
import { Settings } from '@svarness/app/settings/settings.svelte';
import { string_width } from '@svarness/app/string-width';
import { open_test_session } from '@svarness/app/test/session';
import { open_observability } from '@svarness/observability';
import { request_event, tool } from '@svarness/observability/testing';
import {
	notice_parts,
	notice_text,
	themes,
} from '@svarness/presentation';
import { open_database } from '@svarness/sqlite';
import { testRender } from 'opentui-svelte';
import { RGBA } from 'opentui-svelte/core';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { render_app } from '../test/app.ts';
import { frame_with, retry_frame_waits } from '../test/frames.ts';
import NoticeBox from '../transcript/notice-box.svelte';

const now = Date.UTC(2026, 0, 10, 12);

function store() {
	const db = open_database(':memory:');
	onTestFinished(() => db.close());

	return open_observability(db, { redact: (text) => text });
}

const request = (end: number) =>
	request_event(end - 2000, end, {
		input_tokens: 1200,
		output_tokens: 300,
		cost_usd: 0.5,
	});

function seeded() {
	const log = store();
	const where = { workspace: '/w', session_id: 'abcdef123456' };
	const hour = 3_600_000;

	log.record(where, 0, request(now - hour));
	log.record(where, 0, tool('read', now - hour + 10, 100));
	log.record(
		where,
		0,
		tool('run_command', now - hour + 20, 5000, 'Exit code 1.\nboom'),
	);
	log.end_turn();
	log.record(where, 1, tool('read', now - 3 * 24 * hour, 40));
	log.end_turn();

	return log;
}

const observability_text = (
	observability: ObservabilityServices['observability'],
	range: string,
	at = now,
	columns?: number,
) =>
	notice_text(
		observability_notice({ observability }, range, at, columns),
	);

test('an empty log says nothing was recorded and how to open the dashboard', () => {
	const text = observability_text(store(), '');

	expect(text).toBe(
		[
			'Observability › Last 7 days',
			'Nothing was recorded in this range.',
			'Live trace: /observability tui   Browser: /observability',
		].join('\n'),
	);
});

test('no log says it is unavailable', () => {
	expect(observability_text(undefined, '')).toBe(
		'The observability log is not available.',
	);
});

test('a seeded log shows the overview, the tools table and the failures', () => {
	const text = observability_text(seeded(), '24h');

	expect(text).toContain('Observability › Last 24 hours');
	expect(text).toContain(
		'Turns 1  Requests 1  Tool calls 2  Failed 1 (50%)  │  $0.50',
	);
	expect(text).toContain('↑1.2k  ↓300');
	expect(text).toContain('Model latency: p50 2.0s  p95 2.0s');
	expect(text).toMatch(/run_command\s+1\s+1\s+5\.0s\s+5\.0s\s+5\.0s/);
	expect(text).toMatch(/read\s+1\s+0\s+100ms/);
	expect(text).toContain('59m ago run_command: Exit code 1. boom');
	expect(text).toContain('Live trace: /observability tui');
});

test('a caught nested failure is listed separately from the direct call rate', () => {
	const log = store();
	const where = { workspace: '/w', session_id: 's' };
	log.record(where, 0, {
		type: 'tool_start',
		name: 'codemode',
		call_id: 'codemode-' + now,
	});
	log.record(where, 0, {
		type: 'tool_start',
		name: 'read',
		call_id: 'read-' + now,
		parent_call_id: 'codemode-' + now,
	});
	log.record(where, 0, tool('read', now, 50, 'missing'));
	log.record(where, 0, tool('codemode', now, 100));
	const text = observability_text(log, '24h');
	expect(text).toContain('Direct tool calls 1  Failed 0 (0%)');
	expect(text).toContain('Nested codemode calls 1  Failed 1');
	expect(text).toContain('nested read: missing');
});

test('reports retain masked labels without merging or relabelling distinct tools', () => {
	using db = open_database(':memory:');

	const redact = (text: string) =>
		text.replaceAll('secret', 'masked');

	const log = open_observability(db, { redact });
	const where = { workspace: '/w', session_id: 's' };

	for (const [name, label] of [
		['a', 'Same'],
		['b', 'Same'],
		['c', 'd'],
		['d', 'One'],
		['d', 'Two'],
	])
		log.record(where, 0, tool(name, now - 1, 10, undefined, label));
	log.record(
		where,
		0,
		tool('lookup', now - 1, 10, 'failed', 'Find secret'),
	);
	const reopened = open_observability(db, { redact });
	const report = reopened.tools({ from: 0, to: now });
	expect(
		report.tools.map((row) => row.label ?? row.name).sort(),
	).toEqual(['Find masked', 'a', 'b', 'c', 'd']);
	expect(report.tools.find((row) => row.name === 'd')?.calls).toBe(2);
	expect(report.failures[0].tool_name).toBe('lookup');
	const text = observability_text(reopened, '24h');
	expect(text).toMatch(/Find masked\s+1\s+1/);
	expect(text).toContain('ago Find masked: failed');
});

const long_error =
	'Codemode script: tools.edit_file does not exist. Available tools are read, write, edit, run_command and grep, so call tools.edit instead.';

function expect_failure_to_fit(
	name: string,
	error: string,
	columns?: number,
) {
	const log = store();
	const where = { workspace: '/w', session_id: 'abcdef123456' };
	log.record(where, 0, tool(name, now, 200, error));
	log.record(where, 0, request(now));
	log.end_turn();

	const text = observability_text(log, '24h', now, columns);
	expect(text).not.toContain('abcdef12');
	const lines = text.split('\n');

	const at = lines.findIndex((line) =>
		line.startsWith(`0s ago ${name}:`),
	);

	expect(at).toBeGreaterThanOrEqual(0);

	const failure = lines.slice(at);
	const width = notice_width(columns);
	expect(width).toBe(columns ? columns - 6 : 96);

	for (const line of failure)
		expect(string_width(line)).toBeLessThanOrEqual(width);

	return failure;
}

test('at the fallback width a long error wraps onto indented lines without being cut', () => {
	const lines = expect_failure_to_fit('codemode', long_error);
	expect(lines[0]).toContain('tools.edit_file does not exist.');
	expect(lines[1]).toMatch(/^ {2}\S/);
	expect(lines.join('\n')).toContain('call tools.edit instead.');
});

for (const columns of [40, 50, 80, 140]) {
	test(`failure lines fit ${columns} columns, the first counting its head`, () => {
		expect_failure_to_fit('codemode', long_error, columns);
	});
}

test('an unbroken wide error wraps, indents and ends at three lines', () => {
	const lines = expect_failure_to_fit(
		'read',
		'/src/' + '界'.repeat(100),
		40,
	);

	expect(lines).toHaveLength(3);
	expect(lines[0]).toBe('0s ago read:');
	expect(lines[1]).toStartWith('  /src/界');
	expect(lines[2]).toMatch(/^  界+…$/);
});

test('titles, failed counts and failure rows carry the theme roles', () => {
	const rows = notice_parts(
		observability_notice(
			{ observability: seeded() },
			'24h',
			now,
			100,
		),
	);

	const roles = (text: string) =>
		rows
			.filter(Array.isArray)
			.flat()
			.filter((p) => p.text.includes(text))
			.map((p) => p.role);

	expect(roles('Observability ›')).toEqual(['heading']);
	expect(roles('Tools, failing first')).toEqual(['heading']);
	expect(roles('Failed 1')).toEqual(['failure']);
	expect(roles('run_command  ')).toEqual(['failure']);
	expect(roles('read  ')).toEqual([undefined]);
	expect(roles('Exit code 1. boom')).toEqual(['failure']);
});

test('the range changes what is counted', () => {
	const log = seeded();

	expect(observability_text(log, '24h')).toContain('Tool calls 2');
	expect(observability_text(log, 'all')).toContain('Tool calls 3');
});

function busy_week(log = store()) {
	for (let i = 0; i < 24; i++) {
		const where = {
			workspace: '/w',
			session_id: `session${i}-full-id`,
		};

		const error =
			i < 5
				? `\x1b[33mFailure ${i}\x1b[0m: the requested file was not found.\nPlease verify its path in the workspace and try again.`
				: undefined;

		log.record(
			where,
			0,
			tool(
				`example_workspace_tools__action_${i}`,
				now + i,
				200,
				error,
			),
		);
		log.record(where, 0, request(now + i));
		log.end_turn();
	}

	return log;
}

const dashboard_url = 'http://127.0.0.1:9/#token=t';

for (const [range, query] of [
	['30d', '?range=30d'],
	['', ''],
]) {
	test(`the dashboard links target the selected range (${range || 'default'}) and full session IDs`, async () => {
		const notice = observability_notice(
			{
				observability: busy_week(),
				dashboard_url: () => dashboard_url,
			},
			range,
			now + 24,
		);

		const ui = await testRender(NoticeBox, {
			width: 140,
			height: 48,
			props: { notice, theme: themes[0] },
		});

		onTestFinished(async () => ui.dispose());
		await ui.renderOnce();
		const rows = ui.captureCharFrame().split('\n');
		const tools_href = `${dashboard_url}#/observability/tools${query}`;

		for (const [label, href] of [
			['Live trace', `${dashboard_url}#/session`],
			[
				'Overview',
				`${dashboard_url}#/observability/overview${query}`,
			],
			['Tools', tools_href],
			...['4', '3', '2'].map((i) => [
				`Trace session${i}`,
				`${dashboard_url}#/session/session${i}-full-id`,
			]),
			['+19 more → Tools in dashboard', tools_href],
		]) {
			const y = rows.findIndex((row) => row.includes(label));
			expect(y).toBeGreaterThanOrEqual(0);
			expect(ui.renderer.getLinkAt(rows[y].indexOf(label), y)).toBe(
				href,
			);
		}
	});
}

for (const [width, height] of [
	[40, 24],
	[80, 24],
	[140, 48],
]) {
	test(`the ${width}×${height} transcript opens the report at the summary and scrolls to failures`, async () => {
		const s = open_test_session();
		onTestFinished(s.close);
		busy_week(s.stores.observability);

		const ui = await render_app(s.chat, {
			width,
			height,
			welcome: 'Earlier transcript paragraph.\n\n'.repeat(40),
			services: {
				...s.session.services,
				dashboard_url: () => dashboard_url,
			},
		});

		await ui.renderOnce();
		await ui.mockInput.typeText('/observability all');
		ui.mockInput.pressEnter();
		await ui.renderOnce();
		const frame = ui.captureCharFrame().replace(/[│\s]+/g, ' ');

		for (const label of [
			'Observability › All time',
			'Turns 24',
			'Requests 24',
			'Tool calls 24',
			'Failed 5',
			'Overview',
			'Tools',
			'Trace session4',
			'Trace session2',
		])
			expect(frame).toContain(label);

		if (width === 140) {
			expect(frame).toContain('+19 more → Tools in dashboard');
			expect(frame).toContain(
				'Failure 0: the requested file was not found.',
			);
		}

		ui.mockInput.pressKey('END', { ctrl: true });
		const report = await frame_with(ui, 'Failure 0:');
		expect(report).not.toContain('[33m');

		const failure = ui
			.captureSpans()
			.lines.flatMap((row) => row.spans)
			.find((span) => span.text.trim() === 'Failure 0');

		expect(failure?.fg.toInts()).toEqual(
			RGBA.fromHex(themes[0].warning).toInts(),
		);
	});
}

for (const width of [40, 120]) {
	test(`at ${width} columns the terminal follows the current trace without stopping the turn`, async () => {
		const finish = Promise.withResolvers<void>();
		const s = open_test_session({ reply: () => finish.promise });
		const { services } = s.session;
		const log = s.stores.observability;

		const where = {
			workspace: services.workspace,
			session_id: services.current_session(),
		};

		const ui = await render_app(s.chat, { width, services });

		const turn = s.chat.send('go');
		const keys = ui.mockInput;
		const see = (text: string) => frame_with(ui, text, 2000);

		try {
			await ui.renderOnce();
			await keys.typeText('/observability tui');
			keys.pressEnter();
			await see('Session trace: Live');
			log.record(where, 0, request(now));
			await see('request');
			log.record(where, 0, {
				type: 'tool_start',
				call_id: `read-${now}`,
				name: 'read',
			});
			await see('running');
			await keys.typeText('p');
			await see('Session trace: Paused');
			log.record(
				where,
				0,
				tool('read', now, 500, 'File \x1b[33mmiss\x1b[0ming'),
			);
			await ui.renderOnce();
			expect(ui.captureCharFrame()).toContain('running');
			await keys.typeText('p');
			const frame = await see('✗ read');
			expect(frame).toContain('500ms');
			expect(frame).not.toContain('running');
			await keys.typeText('f');
			expect(await see('f all')).not.toContain('request');
			keys.pressEnter();
			expect(await see('File missing')).not.toContain('[33m');
			keys.pressEscape();
			await see('Session trace: Live');
			await keys.typeText('?');
			await see('Trace controls');
			keys.pressEscape();
			await see('f all');
			await keys.typeText('f');
			await see('request');
			keys.pressArrow('left');
			keys.pressEnter();
			expect(await see('› Prompt 1')).not.toContain('✗ read');
			await keys.typeText('n');
			expect(await see('✗ read')).toContain('⌄ Prompt 1');
			await keys.typeText('t');
			expect(await see('t request')).not.toContain('✗ read');
			await keys.typeText('ttt');
			await see('✗ read');
			await keys.typeText('/');
			await see('Search names and errors');
			await keys.typeText('missing');
			await see('missing');
			keys.pressEnter();
			expect(await see('/ missing')).not.toContain('request');
			keys.pressEscape();
			await see('request');
			await keys.typeText('s');
			await see('s duration');
			log.record(where, 0, tool('slow', now + 5000, 4000));
			const sorted = await see('slow');
			expect(sorted.indexOf('slow')).toBeLessThan(
				sorted.indexOf('request'),
			);
			expect(sorted).toContain('━');
			keys.pressKey('p', { ctrl: true });
			await see('Ctrl+X ×');
			log.record(where, 0, tool('live_pin', now + 6000, 10));
			await see('live_pin');
			await keys.typeText('pf');
			await see('pf');
			keys.pressKey('x', { ctrl: true });
			await retry_frame_waits(ui, 2000).waitForFrame(
				(frame) => !frame.includes('Session trace'),
			);
			expect(s.chat.phase).toBe('replying');
			keys.pressBackspace();
			keys.pressBackspace();
			finish.resolve();
			await turn;
			await keys.typeText('/observability trace');
			keys.pressEnter();
			await see('✗ read');

			for (let i = 1; i <= 25; i++)
				log.record(where, 1, tool(`step_${i}`, now + 7000 + i, 1));
			const tail = await see('step_25');
			expect(tail).toContain('⌄ Prompt 2');
			expect(tail).not.toContain('step_2 ');
			await keys.typeText('a');
			const folded = await see('› Prompt 2');
			expect(folded).toContain('› Prompt 1');
			expect(folded).not.toContain('step_25');
			await keys.typeText('n');
			await see('✗ read');
			keys.pressEscape();
			await ui.waitForFrame(
				(frame) => !frame.includes('Session trace'),
			);
		} finally {
			finish.resolve();
			await turn;
			await ui.dispose();
			s.close();
		}
	});
}

test('the range argument is parsed and a bad one is refused', () => {
	expect(parse_range('')).toBe('7d');
	expect(parse_range(' all ')).toBe('all');
	expect(() => parse_range('1y')).toThrow(
		'Usage: /observability [tui|trace|24h|7d|30d|all]',
	);
});

test('Tab completes the ranges after the command', () => {
	expect(completion_at('/observability')).toBeUndefined();
	expect(
		completion_at('/observability ')?.options.map((o) => o.id),
	).toEqual(['tui', 'trace', '24h', '7d', '30d', 'all']);
	expect(
		completion_at('/observability 2')?.options.map((o) => o.id),
	).toEqual(['24h']);
	expect(completion_at('/observability 7d')).toBeUndefined();
	expect(completion_at('/usage ')).toBeUndefined();
});

test('/observability is a registered command that runs through run_command', async () => {
	expect(command_of('/observability 7d')?.id).toBe('observability');

	const s = open_test_session();
	onTestFinished(s.close);

	const result = await run_command(
		'/observability all',
		s.chat,
		new Settings(),
		s.session.services,
	);

	expect(result).toMatchObject({ kind: 'message' });
	expect(
		result.kind === 'message' && notice_text(result.text),
	).toContain('All time');
});

test('tool labels and fallback names keep both ends when shortened', () => {
	const name = 'example_workspace__list_tables';
	const label = 'example_workspace__list_views';
	expect(table_name(name)).toBe('example_wor…ist_tables');
	expect(table_name(name, label)).toBe('example_wor…list_views');
	expect(table_name('docs__read')).toBe('docs__read');
});

test('the tools table lists failing tools before busier healthy ones', () => {
	const log = store();
	const where = { workspace: '/w', session_id: 's1' };

	for (let i = 0; i < 8; i++)
		for (let n = 0; n < 10 + i; n++)
			log.record(where, 0, tool(`ok_${i}`, now + n, 5));
	log.record(where, 0, tool('broken', now, 5, 'boom'));
	log.record(where, 0, request(now));
	log.end_turn();

	const lines = observability_text(log, '30d', now + 100).split('\n');

	const table = lines.slice(
		lines.findIndex((l) => l.startsWith('Tool ')) + 1,
	);

	expect(table[0]).toStartWith('broken');
	expect(table.some((l) => l.startsWith('ok_7'))).toBe(true);
	expect(table.some((l) => l.includes('+4 more'))).toBe(true);
});

test('? closes trace help that was opened from search', async () => {
	const s = open_test_session({ async reply() {} });
	const { services } = s.session;
	const ui = await render_app(s.chat, { width: 120, services });

	try {
		await ui.renderOnce();
		await ui.mockInput.typeText('/observability trace');
		ui.mockInput.pressEnter();
		await frame_with(ui, '? keys', 2000);
		await ui.mockInput.typeText('/');

		const lines = (
			await frame_with(ui, 'Search names and errors', 2000)
		).split('\n');

		const row = lines.findIndex((line) => line.includes('? keys'));
		await ui.mockMouse.click(lines[row].indexOf('? keys'), row);
		await frame_with(ui, 'Trace controls', 2000);
		await ui.mockInput.typeText('?');
		await frame_with(ui, 'f failures', 2000);
	} finally {
		await ui.dispose();
		s.close();
	}
});
