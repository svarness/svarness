import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as types from './types.ts';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, './types.ts'), 'utf8');

// Every contract name another module imports by name.
const required_names = [
	'Api',
	'Model',
	'AssistantMessage',
	'AssistantMessageEvent',
	'Message',
	'Context',
	'Tool',
	'ToolCall',
	'ToolResultMessage',
	'ImageContent',
	'TextContent',
	'ThinkingContent',
	'ModelThinkingLevel',
	'Usage',
	'SimpleStreamOptions',
	'AuthType',
	'AuthInteraction',
	'AuthEvent',
	'AuthPrompt',
	'Credential',
	'ApiKeyCredential',
	'OAuthCredential',
	'CredentialStore',
	'Provider',
	'ClassifierContext',
	'ClassifierModel',
	'ClassifierResult',
	'AssistantStream',
	'Emit',
];

void test('types.ts declares every contract other modules import', () => {
	const missing = required_names.filter(
		(name) =>
			!new RegExp(`export (interface|type) ${name}\\b`).test(source),
	);

	assert.deepEqual(missing, []);
});

void test('type contracts have no runtime imports or values', () => {
	assert.equal(/^\s*import\s+(?!type\s)/m.test(source), false);
	assert.equal(/require\(/.test(source), false);
	assert.deepEqual(Object.keys(types), []);
});
