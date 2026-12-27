import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saved_block } from './replay.ts';
import { restore_block } from './restore-replay.ts';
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

void test('older signatures load on their original assistant blocks', () => {
	const blocks = [
		{
			type: 'thinking',
			thinking: 'reading',
			thinkingSignature: 'sig-1',
		},
		{ type: 'text', text: 'reply', textSignature: 'sig-2' },
		{
			type: 'toolCall',
			name: 'read',
			id: 'a',
			arguments: {},
			thoughtSignature: 'sig-3',
		},
	] as const;

	for (const block of blocks) restore_block('google-vertex', block);
	assert.deepEqual(blocks, [
		{ type: 'thinking', thinking: 'reading', signature: 'sig-1' },
		{ type: 'text', text: 'reply', signature: 'sig-2' },
		{
			type: 'toolCall',
			name: 'read',
			id: 'a',
			arguments: {},
			signature: 'sig-3',
		},
	]);
});

void test('older Responses message IDs and Completions field names survive resume', () => {
	const text = {
		type: 'text' as const,
		text: 'reply',
		textSignature: JSON.stringify({
			v: 1,
			id: 'msg_1',
			phase: 'commentary',
		}),
	};

	restore_block('azure-openai-responses', text);
	assert.deepEqual(text, {
		type: 'text',
		text: 'reply',
		replay: { id: 'msg_1', phase: 'commentary' },
	});

	const thought = {
		type: 'thinking' as const,
		thinking: 'step',
		thinkingSignature: 'reasoning_content',
	};

	restore_block('openai-completions', thought);
	assert.deepEqual(thought, {
		type: 'thinking',
		thinking: 'step',
		replay: { kind: 'field', field: 'reasoning_content' },
	});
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

	const legacy = {
		type: 'thinking' as const,
		thinking: 'reading',
		thinkingSignature: JSON.stringify(details),
	};

	restore_block('openai-completions', legacy);

	const block: AssistantMessage['content'][number] = {
		type: 'thinking',
		thinking: 'reading',
		replay: { kind: 'details', details },
	};

	assert.deepEqual(legacy, block);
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
