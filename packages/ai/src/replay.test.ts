import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saved_block } from './replay.ts';
import type { AssistantMessage, ReasoningDetail } from './types.ts';

const copy = <T>(value: T): T =>
	JSON.parse(JSON.stringify(value).replaceAll('secret', 'masked'));

const opaque = (value: string) =>
	value === 'damaged' ? undefined : value;

void test('signed text retains provider bytes only alongside the original text', () => {
	const block = {
		type: 'thinking',
		thinking: 'reading',
		signature: 'looks-secret',
	} as const;

	assert.equal(
		saved_block(block, copy, opaque).signature,
		'looks-secret',
	);
	assert.equal(
		saved_block({ ...block, thinking: 'secret' }, copy, opaque)
			.signature,
		undefined,
	);
});

void test('Completions preserves encrypted data and signatures separately from readable details', () => {
	const details: ReasoningDetail[] = [
		{ type: 'reasoning.summary', summary: 'secret', data: 'secret' },
		{ type: 'reasoning.encrypted', data: 'looks-secret' },
		{
			type: 'reasoning.text',
			text: 'reading',
			signature: 'looks-secret',
		},
		{ type: 'reasoning.encrypted', data: 'damaged' },
		{ type: 'reasoning.text', text: 'secret', signature: 'signed' },
	];

	const block: AssistantMessage['content'][number] = {
		type: 'thinking',
		thinking: 'reading',
		replay: { kind: 'details', details },
	};

	const saved = saved_block(block, copy, opaque);
	assert.ok(
		saved.type === 'thinking' && saved.replay?.kind === 'details',
	);
	assert.deepEqual(saved.replay.details, [
		{ type: 'reasoning.summary', summary: 'masked', data: 'masked' },
		details[1],
		details[2],
		{ type: 'reasoning.text', text: 'masked' },
	]);
});
