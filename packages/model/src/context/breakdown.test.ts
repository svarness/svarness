import {
	scripted_assistant_message,
	scripted_text,
	scripted_thinking,
	scripted_tool_call,
} from '@svarness/ai/testing';
import type { ChatMessage, RequestRecord } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { workspace_tools } from '../tools/workspace.ts';
import {
	build_breakdown,
	conversation_parts,
	create_context_view,
	scale_parts,
	type PromptSnapshot,
} from './breakdown.ts';

const request = (
	over: Partial<RequestRecord> = {},
): RequestRecord => ({
	started_at: 0,
	ended_at: 1,
	input_tokens: 9000,
	output_tokens: 10,
	cache_read_tokens: 0,
	cache_write_tokens: 0,
	cost_usd: 0,
	context_window: 100_000,
	...over,
});

const snapshot: PromptSnapshot = {
	parts: {
		tools: true,
		change: false,
		command: false,
		context: false,
		widgets: false,
		views: false,
		recall: false,
		docs: false,
	},
	tools: workspace_tools().slice(0, 1),
	agent: {
		files: [{ path: '/work/AGENTS.md', content: 'x'.repeat(4000) }],
		skills: [],
		warnings: [],
		cwd: '/work',
		home: '/home/u',
	},
};

const sum = (parts: readonly { tokens: number }[]) =>
	parts.reduce((n, p) => n + p.tokens, 0);

test('scaled parts add up to the total, largest first', () => {
	const parts = scale_parts(
		[
			{ label: 'a', tokens: 100 },
			{ label: 'b', tokens: 300 },
			{ label: 'c', tokens: 100 },
		],
		1001,
	);

	expect(sum(parts)).toBe(1001);
	expect(parts.map((p) => p.label)).toEqual(['b', 'a', 'c']);
	expect(parts[0].tokens).toBe(601);
});

test('scaling down also lands on the total, and drops what vanishes', () => {
	const parts = scale_parts(
		[
			{ label: 'big', tokens: 100_000 },
			{ label: 'tiny', tokens: 1 },
		],
		10,
	);

	expect(parts).toEqual([{ label: 'big', tokens: 10 }]);
});

test('with nothing to scale the parts stay as they are', () => {
	expect(scale_parts([], 50)).toEqual([]);
	expect(scale_parts([{ label: 'a', tokens: 5 }], 0)).toEqual([
		{ label: 'a', tokens: 5 },
	]);
});

test('the breakdown names each part and totals the real input count', () => {
	const messages: ChatMessage[] = [
		{ role: 'user', text: 'u'.repeat(2000) },
		{
			role: 'assistant',
			text: 'a'.repeat(400),
			thinking: { text: 't'.repeat(800), started_at: 0 },
			telemetry: {
				requests: [request({ cache_read_tokens: 1000 })],
				tools: [
					{
						call_id: '1',
						name: 'read',
						started_at: 0,
						ended_at: 1,
						is_error: false,
						result_bytes: 40_000,
					},
				],
			},
		},
	];

	const found = build_breakdown(snapshot, messages);

	expect(found?.used).toBe(10_000);
	expect(found?.window).toBe(100_000);
	expect(sum(found?.parts ?? [])).toBe(10_000);

	const labels = found?.parts.map((p) => p.label) ?? [];
	expect(labels[0]).toBe('Tool result: read');
	expect(labels).toContain('Project file: /work/AGENTS.md');
	expect(labels).toContain('Tool definitions: 1 tool');
	expect(labels).toContain('Your messages');
	expect(labels).toContain('Thinking this turn');

	const sizes = found?.parts.map((p) => p.tokens) ?? [];
	expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
});

test('a reply that called no tools leaves its own text out', () => {
	const messages: ChatMessage[] = [
		{ role: 'user', text: 'hi' },
		{
			role: 'assistant',
			text: 'a'.repeat(4000),
			telemetry: { requests: [request()], tools: [] },
		},
	];

	const labels = build_breakdown(snapshot, messages)?.parts.map(
		(p) => p.label,
	);

	expect(labels).not.toContain('Replies');
});

test('only the biggest tool results are named', () => {
	const tool = (name: string, result_bytes: number) => ({
		call_id: name,
		name,
		started_at: 0,
		ended_at: 1,
		is_error: false,
		result_bytes,
	});

	const found = build_breakdown(snapshot, [
		{ role: 'user', text: 'go' },
		{
			role: 'assistant',
			text: '',
			telemetry: {
				requests: [request()],
				tools: [
					tool('a', 4000),
					tool('b', 8000),
					tool('c', 2000),
					tool('d', 400),
					tool('e', 400),
				],
			},
		},
	]);

	const labels = found?.parts.map((p) => p.label) ?? [];
	expect(labels).toContain('Tool result: b');
	expect(labels).toContain('Tool result: a');
	expect(labels).toContain('Tool result: c');
	expect(labels).toContain('Other tool results: 2');
	expect(labels).not.toContain('Tool result: d');
});

test('live tool rounds count each block separately and use a fixed size for images', () => {
	const image = {
		name: 'shot.png',
		data: 'data',
		mime: 'image/png',
		bytes: 3,
	};

	const call = scripted_tool_call('read', { path: 'a' });

	const messages = [
		scripted_assistant_message([
			scripted_text('a'),
			scripted_thinking('b'),
			call,
		]),
		{
			role: 'toolResult',
			toolName: call.name,
			toolCallId: call.id,
			content: [
				scripted_text('abc'),
				{ type: 'image', data: 'data', mimeType: image.mime },
			],
		},
	];

	const parts = conversation_parts([
		{
			role: 'user',
			text: 'hello',
			images: [image, { ...image, omitted: true }],
		},
		{
			role: 'assistant',
			text: '',
			tool_context: { messages, text_end: 0 },
			telemetry: { requests: [request()], tools: [] },
		},
	]);

	expect(
		Object.fromEntries(
			parts.map(({ label, tokens }) => [label, tokens]),
		),
	).toMatchObject({
		'Your messages': 2,
		Replies: 1,
		'Thinking in tool rounds': 1,
		'Tool calls': 4,
		Images: 1200,
		'Tool result: read': 1201,
	});
});

test('no request means no breakdown, and none before a reply', () => {
	expect(
		build_breakdown(snapshot, [{ role: 'user', text: 'hi' }]),
	).toBeUndefined();

	expect(create_context_view().breakdown([])).toBeUndefined();
});
