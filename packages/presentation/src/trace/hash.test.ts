import { expect, test } from 'vite-plus/test';
import {
	observability_hash,
	parse_observability_route,
	parse_trace_route,
	trace_hash,
} from './hash.ts';

test('observability hashes leave defaults out and carry the sessions filters', () => {
	expect(observability_hash({ view: 'overview', range: '7d' })).toBe(
		'#/observability/overview',
	);
	expect(observability_hash({ view: 'tools', range: '30d' })).toBe(
		'#/observability/tools?range=30d',
	);
	expect(
		observability_hash({
			view: 'sessions',
			range: 'all',
			search: 'a b',
			workspace: '/repo',
		}),
	).toBe(
		'#/observability/sessions?range=all&q=a+b&workspace=%2Frepo',
	);
	expect(
		observability_hash({ view: 'tools', range: '7d', search: 'x' }),
	).toBe('#/observability/tools');
});

test('parse_observability_route reads back what observability_hash builds', () => {
	for (const where of [
		{ view: 'overview', range: '7d', search: '', workspace: '' },
		{ view: 'evals', range: 'all', search: '', workspace: '' },
		{ view: 'tools', range: '30d', search: '', workspace: '' },
		{
			view: 'sessions',
			range: 'all',
			search: 'a b',
			workspace: '/r',
		},
		{ view: 'sessions', range: '24h', search: '', workspace: '' },
	] as const)
		expect(
			parse_observability_route(observability_hash(where)),
		).toEqual(where);
});

test('a terminal trace option is not a dashboard range', () => {
	expect(
		parse_observability_route('#/observability/tools?range=trace')
			.range,
	).toBe('7d');
});

test('trace hashes name the session and the span', () => {
	expect(trace_hash({})).toBe('#/session');
	expect(trace_hash({ session: 'a/b' })).toBe('#/session/a%2Fb');
	expect(trace_hash({ session: 'abc', span: 3 })).toBe(
		'#/session/abc?span=3',
	);
	expect(trace_hash({ span: 0 })).toBe('#/session?span=0');
});

test('the address names a session and a span', () => {
	expect(parse_trace_route('#/session')).toEqual({
		session: undefined,
		span: undefined,
	});

	expect(parse_trace_route('#/session/abc-1?span=42')).toEqual({
		session: 'abc-1',
		span: 42,
	});

	expect(parse_trace_route('#/session?span=7')).toEqual({
		session: undefined,
		span: 7,
	});

	expect(
		parse_trace_route('#/session/abc?span=x')?.span,
	).toBeUndefined();
	expect(parse_trace_route('#/observability')).toBeUndefined();
	expect(parse_trace_route('#/sessions')).toBeUndefined();
	expect(parse_trace_route('#/session/%E0%A4%A')).toBeUndefined();
	expect(parse_trace_route('')).toBeUndefined();
});

test('trace_hash and parse_trace_route round-trip', () => {
	for (const route of [
		{ session: undefined, span: undefined },
		{ session: undefined, span: 3 },
		{ session: 'a b/c', span: undefined },
		{ session: 'abc', span: 99 },
		{ session: 'ab/c', span: 12, tab: 'events' as const },
	])
		expect(parse_trace_route(trace_hash(route))).toEqual(route);
});
