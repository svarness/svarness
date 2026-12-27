import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replay_signature } from './replay.ts';

const mask = (value: string) => value.replaceAll('secret', 'masked');

const opaque = (value: string) =>
	value === 'damaged' ? undefined : value;

void test('signed thinking retains provider bytes only alongside the original text', () => {
	for (const api of [
		'anthropic-messages',
		'bedrock-converse-stream',
		'google-vertex',
		'pi-messages',
	]) {
		const signature = (thinking: string) =>
			replay_signature(
				api,
				{
					type: 'thinking',
					thinking,
					thinkingSignature: 'looks-secret',
				},
				mask,
				opaque,
			)?.value;

		assert.equal(signature('reading'), 'looks-secret');
		assert.equal(signature('secret'), undefined);
	}
});

void test('Google distinguishes text and function call signatures from readable fields', () => {
	const text = {
		type: 'text',
		text: 'reading',
		textSignature: 'looks-secret',
	} as const;

	assert.deepEqual(
		replay_signature('google-generative-ai', text, mask, opaque),
		{
			key: 'textSignature',
			value: 'looks-secret',
		},
	);
	assert.deepEqual(
		replay_signature(
			'google-vertex',
			{
				type: 'toolCall',
				name: 'read',
				id: 'a',
				arguments: {},
				thoughtSignature: 'looks-secret',
			},
			mask,
			opaque,
		),
		{ key: 'thoughtSignature', value: 'looks-secret' },
	);
	assert.equal(
		replay_signature('unknown', text, mask, opaque),
		undefined,
	);
});

void test('Completions separates encrypted data and signatures from text in reasoning details', () => {
	const details = [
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

	const field = replay_signature(
		'openai-completions',
		{
			type: 'thinking',
			thinking: 'reading',
			thinkingSignature: JSON.stringify(details),
		},
		mask,
		opaque,
	);

	assert.deepEqual(JSON.parse(field?.value ?? 'null'), [
		{ type: 'reasoning.summary', summary: 'masked', data: 'masked' },
		details[1],
		details[2],
		{ type: 'reasoning.text', text: 'masked' },
	]);
});
