import { empty_totals } from '@svarness/domain/testing';
import { expect, test } from 'vite-plus/test';
import {
	is_overview_empty,
	observability_range,
} from './observability-range.ts';

test('an overview needs a turn, request or tool call, not just a session', () => {
	const empty = { ...empty_totals(), sessions: 1 };
	expect(is_overview_empty(empty)).toBe(true);
	expect(is_overview_empty({ ...empty, turns: 1 })).toBe(false);
	expect(is_overview_empty({ ...empty, requests: 1 })).toBe(false);
	expect(is_overview_empty({ ...empty, tool_calls: 1 })).toBe(false);
});

test('the viewer offset travels with the range without shifting its bounds', () => {
	const now = Date.UTC(2026, 0, 31, 12);
	const offset_ms = -5 * 3_600_000;

	expect(observability_range('30d', now, offset_ms)).toEqual({
		from: Date.UTC(2026, 0, 1, 12),
		to: now + 1,
		offset_ms,
	});
});
