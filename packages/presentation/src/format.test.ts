import { request_record } from '@svarness/domain/testing';
import { expect, test } from 'vite-plus/test';
import {
	agent_usage_text,
	ago,
	compact,
	duration_text,
	meter_text,
	percent_text,
	reply_ms,
	scope_label,
	tokens_text,
	usage_line,
	worked_text,
} from './format.ts';

test('a reply took from its first start to its last end, as /usage sums it', () => {
	const request = (started_at: number, ended_at: number) =>
		request_record({ started_at, ended_at });

	const tool = (started_at: number, ended_at: number) => ({
		call_id: 'c',
		name: 'read',
		started_at,
		ended_at,
		is_error: false,
		result_bytes: 0,
	});

	const telemetry = {
		requests: [request(1_000, 2_000), request(4_000, 5_500)],
		tools: [tool(2_000, 4_000)],
	};

	expect(reply_ms(telemetry)).toBe(4_500);
	expect(usage_line(telemetry)).to_end_with('4.5s');
	expect(worked_text(telemetry)).toBe('Worked for 4.5s');
	expect(
		usage_line({ requests: [request(0, 1_458_100)], tools: [] }),
	).to_end_with('24m 18s');
	expect(reply_ms({ requests: [], tools: [] })).toBe(0);
});

test('reply usage shows the model ID without its routing path', () => {
	const model =
		'accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast';

	const requests = [request_record({ model })];

	expect(usage_line({ requests, tools: [] })).to_start_with(
		'deepseek-v4p1-flash-1017-ultrafast  1 request',
	);
});

test('age uses elapsed seconds or whole minutes', () => {
	expect(ago(0, 3000)).toBe('3s ago');
	expect(ago(0, 125_000)).toBe('2m ago');
});

test('usage identifies the scope of the totals', () => {
	expect(scope_label('session')).toBe('This session');
	expect(scope_label('workspace')).toBe('This workspace');
});

test('the context meter reads used, window and percent', () => {
	expect(
		meter_text({
			used: 42_300,
			window: 200_000,
			percent: 21,
			warn: false,
		}),
	).toBe('42k / 200k (21%)');

	expect(
		meter_text({ used: 850, window: 8000, percent: 11, warn: false }),
	).toBe('850 / 8.0k (11%)');
});

test('compact counts use millions in token summaries and context meters', () => {
	expect(
		[
			999, 1000, 10_000, 999_000, 1_000_000, 10_000_000,
			1_500_000_000, 112_000_000_000,
		].map(compact),
	).toEqual([
		'999',
		'1.0k',
		'10k',
		'999k',
		'1.0M',
		'10M',
		'1.5B',
		'112B',
	]);
	expect(tokens_text(4_042_000, 112_300_000)).toBe('↑4.0M  ↓112M');
	expect(
		meter_text({
			used: 4_042_000,
			window: 10_000_000,
			percent: 40,
			warn: false,
		}),
	).toBe('4.0M / 10M (40%)');
});

test('compact rolls over to the next suffix when rounding reaches 1000', () => {
	expect(
		[
			9_949, 9_950, 9_999, 999_499, 999_500, 999_999, 999_950_000,
			999_999_999, 999_950_000_000,
		].map(compact),
	).toEqual([
		'9.9k',
		'10k',
		'10k',
		'999k',
		'1.0M',
		'1.0M',
		'1.0B',
		'1.0B',
		'1000B',
	]);
});

test('finished durations roll over without showing 60 seconds or 60 minutes', () => {
	expect(duration_text(59_949)).toBe('59.9s');
	expect(duration_text(59_950)).toBe('1m 0s');
	expect(duration_text(3_600_000)).toBe('1h 0m 0s');
	expect(duration_text(3_723_000)).toBe('1h 2m 3s');
});

test('a share reads as a percent and a short duration as ms or seconds', () => {
	expect(percent_text(0)).toBe('0%');
	expect(percent_text(0.052)).toBe('5.2%');
	expect(percent_text(0.5)).toBe('50%');
	expect(duration_text(120.4)).toBe('120ms');
	expect(duration_text(1500)).toBe('1.5s');
});

test('an agent line includes optional usage details', () => {
	const agent = {
		id: 'a',
		name: 'ada',
		turns: 1,
		requests: 4,
		tools: 2,
		input_tokens: 1200,
		output_tokens: 85,
		cache_read_tokens: 0,
		cost_usd: 0,
		duration_ms: 1000,
	};

	expect(agent_usage_text(agent)).not.toContain('remote');
	expect(
		agent_usage_text({ ...agent, detail: 'remote 1m 2s' }),
	).to_end_with('  │  remote 1m 2s');
});
