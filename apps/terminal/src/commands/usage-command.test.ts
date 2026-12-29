import { open_test_session } from '@svarness/app/test/session';
import { usage_notice } from '@svarness/app/usage-text';
import { create_usage_source } from '@svarness/app/widgets/usage-source.svelte';
import type { ChatModel } from '@svarness/domain';
import { observe_model } from '@svarness/observability';
import { request_event } from '@svarness/observability/testing';
import { notice_text, themes } from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { flushSync } from 'svelte';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { render_app } from '../test/app.ts';
import { frame_with } from '../test/frames.ts';
import NoticeBox from '../transcript/notice-box.svelte';

const totals = {
	turns: 1,
	requests: 1,
	tools: 1,
	tool_errors: 1,
	input_tokens: 1200,
	output_tokens: 50,
	cache_read_tokens: 0,
	cost_usd: 0.012,
	duration_ms: 2000,
};

const usage = () => ({
	totals,
	tools: [{ name: 'read', calls: 1, errors: 1, avg_ms: 12 }],
});

const summary =
	'This session: 1 turn  1 request  1 tool call (1 failed)  │  ↑1.2k  ↓50  │  $0.01  2.0s';

test('a widget started mid-reply shows unknown usage until the active run is available', () => {
	const { chat, sources, close, session, stores } =
		open_test_session();

	onTestFinished(close);
	const { services } = session;
	sources.push(create_usage_source(chat, services));
	chat.phase = 'replying';
	const widget = chat.watch('usage');
	expect(widget.value.text).toContain('Active usage unknown');

	const where = {
		workspace: '/project',
		session_id: services.current_session(),
	};

	const log = stores.observability;
	log.record(where, 0, request_event(1, 2));
	log.end_turn(where);
	log.record(where, 0, request_event(3, 4));
	flushSync();
	expect(widget.value.text).toContain('0 saved + 1 active');
	log.end_turn(where);
	expect(services.usage('session').active).toBeNull();
	chat.phase = 'checking';
	flushSync();
	expect(widget.value.text).not.toMatch(/active/i);
});

for (const width of [44, 110]) {
	test(`recorded requests update the pinned widget and directive at ${width} columns`, async () => {
		let model: ChatModel;

		const s = open_test_session({
			reply: (input) => model.reply(input),
		});

		onTestFinished(s.close);
		const { chat, stores, session, sources } = s;
		const { services } = session;
		const finish = Promise.withResolvers<void>();
		let record!: () => void;
		model = observe_model(
			{
				async reply({ on_event, messages }) {
					on_event({
						type: 'text',
						delta: '::usage(scope=session)\n',
					});
					record = () =>
						on_event(
							request_event(1, 2, {
								input_tokens: 100,
								output_tokens: 10,
								cost_usd: 0.25,
							}),
						);

					if (messages.length === 1) record();
					else await finish.promise;
				},
			},
			stores,
			{
				workspace: '/project',
				session: () => services.current_session(),
				messages: () => chat.messages,
			},
		);
		const id = services.current_session();
		await chat.send('first');
		services.new_session();
		services.resume_session(id);
		sources.push(create_usage_source(chat, services));
		const widget = chat.watch('usage');

		const ui = await render_app(chat, {
			width,
			height: 44,
			services,
		});

		const reply = chat.send('next');
		expect(services.usage('session').active).toBeNull();

		for (const n of [1, 2]) {
			record();
			flushSync();
			const split = `1 saved + ${n} active`;
			expect(widget.value.text).toContain(split);
			expect(widget.value.data).toMatchObject({
				totals: { requests: 1 },
				active: {
					requests: n,
					input_tokens: 100 * n,
					output_tokens: 10 * n,
					cost_usd: n * 0.25,
				},
			});
			expect(notice_text(usage_notice(services))).toContain(split);
			expect(services.usage('workspace').totals.requests).toBe(1);
			await ui.renderOnce();
			const frame = ui.captureCharFrame().replace(/[│\s]+/g, ' ');
			expect(frame.split(split).length).toBeGreaterThanOrEqual(3);
		}

		finish.resolve();
		await reply;
		flushSync();
		expect(widget.value.text).toContain('3 requests');
		expect(widget.value.text).not.toMatch(/active/i);
		expect(services.usage('session').totals).toMatchObject({
			requests: 3,
			cost_usd: 0.75,
		});
	});
}

test('the usage directive reads once, the live and restored widgets render their own readings', async () => {
	const s = open_test_session({
		async reply({ on_event, widgets }) {
			on_event({ type: 'text', delta: '::usage(scope=session)' });
			await widgets?.watch('usage', {});
		},
	});

	onTestFinished(s.close);
	s.sources.push(create_usage_source(s.chat, { usage }));

	const saved = 'This session: 9 turns, 10 requests';
	s.chat.restore([
		{
			role: 'assistant',
			text: '::widget(id=1)',
			widgets: [
				{
					id: 1,
					source: 'usage',
					args: {},
					updated_at: 0,
					value: { status: 'ok', text: saved },
				},
			],
		},
	]);
	await s.chat.send('usage');

	const read = vi.fn(usage);

	const ui = await render_app(s.chat, {
		width: 110,
		height: 32,
		kitty: false,
		services: { ...s.session.services, usage: read },
	});

	await ui.renderOnce();
	const frame = ui.captureCharFrame();
	expect(frame.split(summary)).toHaveLength(3);
	expect(frame).toContain(saved);
	expect(read).toHaveBeenCalledTimes(1);
});

test('the usage notice labels totals and marks failed tools', () => {
	const lines = usage_notice({ usage });
	expect(notice_text(lines)).toStartWith(summary);
	expect(lines.flat()).toContainEqual({
		text: 'This session',
		role: 'heading',
	});
	expect(lines.flat()).toContainEqual({
		text: 'read x1 (1 failed) 12ms',
		role: 'failure',
	});
});

for (const width of [44, 110]) {
	test(`usage totals, failures and charts render at ${width} columns`, async () => {
		const notice = [
			...usage_notice(
				{
					usage: () => ({
						...usage(),
						totals: { ...totals, cache_read_tokens: 1500 },
						models: [
							{
								provider: 'p',
								model: 'small',
								cache_write_tokens: 300,
								cost_usd: 0.012,
							},
						],
					}),
					session_name: () => 'Review',
				},
				[
					{
						role: 'assistant',
						text: '',
						telemetry: {
							tools: [],
							requests: [
								{
									...totals,
									model: 'small',
									provider: 'p',
									started_at: 0,
									ended_at: 1,
									context_window: 4800,
									cache_write_tokens: 0,
								},
							],
						},
					},
				],
			),
		];

		const ui = await testRender(NoticeBox, {
			width,
			height: 30,
			props: { notice, theme: themes[0] },
		});

		onTestFinished(async () => ui.dispose());
		await ui.renderOnce();
		const rows = ui.captureCharFrame().split('\n');

		const columns = rows
			.map((row) => row.search(/[█░]{20}/))
			.filter((cell) => cell >= 0);

		expect(columns).toHaveLength(8);
		expect(new Set(columns).size).toBe(1);
		const frame = rows.join(' ').replace(/[│\s]+/g, ' ');
		expect(frame).toContain(summary.replace(/[│\s]+/g, ' '));
		expect(frame).toContain('Review • p/small');
		expect(frame).toMatch(/Context .*25%/);
		expect(frame).toContain('Cache hits ██████████░░░░░░░░░░ 50%');
		expect(frame).toContain('p/small ████████████████████ 0.012');
		expect(frame).toContain('read ████████████████████ 1');
		expect(frame).toContain('read x1 (1 failed) 12ms');
		expect(frame).toContain('› This workspace');
		expect(frame).not.toContain('Top tools: read x1');

		const row = rows.findIndex((line) =>
			line.includes('This workspace'),
		);

		await ui.mockMouse.click(3, row);
		const opened = await frame_with(ui, 'Top tools: read x1');
		expect(opened).toContain('⌄ This workspace');
	});
}
