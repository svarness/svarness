import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	oauth_authorize,
	oauth_login,
	oauth_provider_ids,
	oauth_refresh,
	supports_oauth,
} from '../oauth.ts';
import { parse_authorization_input as parse_anthropic } from './anthropic.ts';
import { LOGIN_CANCELLED, poll_device_code } from './device-code.ts';
import { normalize_domain } from './github-copilot.ts';
import { parse_authorization_input as parse_codex } from './openai-codex.ts';
import { generate_pkce } from './pkce.ts';
import { normalize_gateway } from './radius.ts';
import {
	base64url_decode,
	base64url_encode,
	random_bytes,
	random_hex,
	random_token,
	random_uuid,
	UUID_PATTERN,
} from './random.ts';
import { trusted_http_url, trusted_https_url } from './trusted.ts';

void test('pkce pairs a 43 character verifier with its base64url SHA-256 challenge', async () => {
	const { verifier, challenge } = await generate_pkce();

	assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
	assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);

	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(verifier),
	);

	assert.equal(challenge, base64url_encode(new Uint8Array(digest)));
	assert.notEqual((await generate_pkce()).verifier, verifier);
});

void test('base64url helpers round-trip without padding', () => {
	for (const value of ['', 'a', 'ab', 'abc', 'abcd', 'hello world']) {
		const encoded = base64url_encode(new TextEncoder().encode(value));

		assert.equal(encoded.includes('='), false);
		assert.equal(
			encoded,
			Buffer.from(value).toString('base64url'),
			value,
		);
		assert.equal(base64url_decode(encoded), value);
	}

	assert.equal(base64url_decode('a'), undefined, 'impossible length');
	assert.equal(
		base64url_decode('not*base64'),
		undefined,
		'bad alphabet',
	);
});

void test('random helpers use the expected alphabets', () => {
	assert.match(random_token(32), /^[A-Za-z0-9_-]{43}$/);
	assert.match(random_hex(16), /^[0-9a-f]{32}$/);
	assert.match(random_uuid(), UUID_PATTERN);
	assert.equal(random_bytes(3).length, 3);
	assert.notEqual(random_hex(8), random_hex(8));
});

void test('only http and https urls are trusted', () => {
	assert.equal(
		trusted_http_url('https://auth.example.com/device'),
		'https://auth.example.com/device',
	);
	assert.equal(
		trusted_http_url('http://127.0.0.1:1455/auth/callback'),
		'http://127.0.0.1:1455/auth/callback',
	);
	assert.equal(trusted_http_url('file:///etc/passwd'), undefined);
	assert.equal(trusted_http_url('javascript:alert(1)'), undefined);
	assert.equal(trusted_http_url('myapp://callback'), undefined);
	assert.equal(trusted_http_url('not a url'), undefined);
	assert.equal(trusted_http_url(undefined), undefined);
	assert.equal(trusted_https_url('http://example.com'), undefined);
	assert.equal(
		trusted_https_url('https://example.com'),
		'https://example.com/',
	);
	// Percent-encoding happens while parsing, so a control character cannot
	// survive into a terminal hyperlink.
	assert.equal(
		trusted_http_url('https://example.com/\u0007bell'),
		'https://example.com/%07bell',
	);
});

void test('device polling returns the completed value after pending responses', async () => {
	let polls = 0;

	const value = await poll_device_code<string>({
		interval_seconds: 0.001,
		expires_in_seconds: 30,
		signal: new AbortController().signal,
		poll: async () => {
			polls += 1;

			return polls < 2
				? { status: 'pending' }
				: { status: 'complete', value: 'token' };
		},
	});

	assert.equal(value, 'token');
	assert.equal(polls, 2);
});

void test('device polling stops at the deadline without polling', async () => {
	let polls = 0;

	await assert.rejects(
		poll_device_code({
			interval_seconds: 1,
			expires_in_seconds: 0,
			signal: new AbortController().signal,
			poll: async () => {
				polls += 1;

				return { status: 'pending' as const };
			},
		}),
		{ message: 'Device flow timed out' },
	);

	assert.equal(polls, 0);
});

void test('device polling reports a slow_down run as a clock-drift timeout', async () => {
	const started = Date.now();

	await assert.rejects(
		poll_device_code({
			interval_seconds: 1,
			expires_in_seconds: 2,
			signal: new AbortController().signal,
			poll: async () => ({ status: 'slow_down' as const }),
		}),
		{ message: /slow_down responses/ },
	);

	assert.ok(Date.now() - started < 5000);
});

void test('device polling rejects a failed response with its message', async () => {
	await assert.rejects(
		poll_device_code({
			interval_seconds: 1,
			expires_in_seconds: 30,
			signal: new AbortController().signal,
			poll: async () => ({
				status: 'failed' as const,
				message: 'denied',
			}),
		}),
		{ message: 'denied' },
	);
});

void test('device polling aborts out of a wait', async () => {
	const controller = new AbortController();

	const pending = poll_device_code({
		interval_seconds: 30,
		expires_in_seconds: 60,
		wait_before_first_poll: true,
		signal: controller.signal,
		poll: async () => ({ status: 'pending' as const }),
	});

	controller.abort();

	await assert.rejects(pending, { message: LOGIN_CANCELLED });
});

void test('anthropic authorization input accepts a code, code#state, a query string and a redirect url', () => {
	const cases: [string, { code?: string; state?: string }][] = [
		['  ', {}],
		['the-code', { code: 'the-code' }],
		['the-code#the-state', { code: 'the-code', state: 'the-state' }],
		['code=abc&state=def', { code: 'abc', state: 'def' }],
		[
			'https://platform.claude.com/oauth/code/callback?code=abc&state=def',
			{ code: 'abc', state: 'def' },
		],
	];

	for (const [input, expected] of cases)
		assert.deepEqual(parse_anthropic(input), expected, input);
});

void test('codex authorization input parses the same shapes', () => {
	assert.deepEqual(parse_codex('abc'), { code: 'abc' });
	assert.deepEqual(parse_codex('abc#state1'), {
		code: 'abc',
		state: 'state1',
	});
	assert.deepEqual(
		parse_codex('https://localhost/auth/callback?code=c&state=s'),
		{
			code: 'c',
			state: 's',
		},
	);
	assert.deepEqual(parse_codex(''), {});
});

void test('copilot domains and radius gateways normalize to a host and an origin', () => {
	assert.equal(
		normalize_domain('company.ghe.com'),
		'company.ghe.com',
	);
	assert.equal(
		normalize_domain('https://company.ghe.com/'),
		'company.ghe.com',
	);
	assert.equal(normalize_domain('   '), undefined);
	assert.equal(normalize_domain('http://'), undefined);

	assert.equal(
		normalize_gateway('radius.example.com'),
		'https://radius.example.com',
	);
	assert.equal(
		normalize_gateway('https://radius.example.com//'),
		'https://radius.example.com',
	);
});

void test('the flow table covers the nine providers with built-in sign-in', () => {
	assert.deepEqual(
		new Set(oauth_provider_ids()),
		new Set([
			'anthropic',
			'openai',
			'openai-codex',
			'github-copilot',
			'kimi-coding',
			'meta',
			'openrouter',
			'radius',
			'xai',
		]),
	);

	assert.equal(supports_oauth('anthropic'), true);
	assert.equal(supports_oauth('google'), false);
	assert.equal(supports_oauth('google-ai-ultra'), false);
	assert.equal(supports_oauth('prototype'), false);
});

void test('an unsupported provider never falls back to another flow', async () => {
	const interaction = {
		signal: new AbortController().signal,
		prompt: async () => {
			throw new Error('must not prompt');
		},
		notify: () => {
			throw new Error('must not notify');
		},
	};

	await assert.rejects(oauth_login('google', interaction), {
		message:
			/google has no OAuth sign-in here\. Supported: anthropic/,
	});

	assert.throws(
		() =>
			oauth_authorize('google', {
				type: 'oauth',
				access: 'a',
				refresh: 'r',
				expires: 0,
			}),
		{ message: /has no OAuth sign-in here/ },
	);
	await assert.rejects(
		oauth_refresh('google', {
			type: 'oauth',
			access: 'a',
			refresh: 'r',
			expires: 0,
		}),
		{ message: /has no OAuth sign-in here/ },
	);
});

void test('authorize derives only the request auth each provider needs', () => {
	const credential = {
		type: 'oauth' as const,
		access: 'access-token',
		refresh: 'refresh-token',
		expires: 0,
	};

	assert.deepEqual(oauth_authorize('anthropic', credential), {
		apiKey: 'access-token',
	});
	assert.deepEqual(oauth_authorize('openrouter', credential), {
		apiKey: 'access-token',
	});
	// Kimi sends its own header and has no api key at all.
	assert.deepEqual(oauth_authorize('kimi-coding', credential), {
		headers: { Authorization: 'Bearer access-token' },
	});
	// Copilot's token names the proxy endpoint for this account.
	assert.deepEqual(
		oauth_authorize('github-copilot', {
			...credential,
			access:
				'tid=1;exp=1;proxy-ep=proxy.individual.githubcopilot.com;',
		}),
		{
			apiKey:
				'tid=1;exp=1;proxy-ep=proxy.individual.githubcopilot.com;',
			baseUrl: 'https://api.individual.githubcopilot.com',
		},
	);
	assert.deepEqual(
		oauth_authorize('github-copilot', {
			...credential,
			access: 'no-proxy-ep',
			enterpriseUrl: 'company.ghe.com',
		}),
		{
			apiKey: 'no-proxy-ep',
			baseUrl: 'https://copilot-api.company.ghe.com',
		},
	);
});

void test('a non-oauth credential is rejected instead of being coerced', async () => {
	// SAFETY: the stored credential has the wrong type on purpose; the flow must
	// reject it at runtime instead of coercing an api_key credential.
	await assert.rejects(
		oauth_refresh('anthropic', {
			type: 'api_key',
			key: 'k',
		} as never),
		{ message: /anthropic has no stored OAuth credential/ },
	);
});
