import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	cache_retention,
	clamp_prompt_cache_key,
	thinking_budget,
} from './adapter-shared.ts';

void test('cache retention takes the request value, then the environment', () => {
	assert.equal(
		cache_retention(
			{ cacheRetention: 'none', env: { PI_CACHE_RETENTION: 'long' } },
			'short',
		),
		'none',
	);
	assert.equal(
		cache_retention({ env: { PI_CACHE_RETENTION: 'long' } }, 'short'),
		'long',
	);
	assert.equal(cache_retention({}, 'short'), 'short');
});

void test('a caller without a retention default gets none', () => {
	assert.equal(cache_retention({}, undefined), undefined);
});

void test('an adapter that also reads process.env supplies its own lookup', () => {
	assert.equal(
		cache_retention({ env: {} }, 'short', () => 'long'),
		'long',
	);
});

void test('a prompt cache key is cut at 64 characters, not code units', () => {
	const astral = '😀'.repeat(70);
	const clamped = clamp_prompt_cache_key(astral);

	assert.equal(clamped, '😀'.repeat(64));
	assert.equal(clamped.length, 128);
	assert.equal(clamp_prompt_cache_key('short'), 'short');
});

void test('a thinking budget override is read by the level its key names', () => {
	assert.equal(thinking_budget('medium', undefined), 8192);
	assert.equal(thinking_budget('medium', { high: 4096 }), 8192);
	assert.equal(thinking_budget('xhigh', { high: 4096 }), 4096);
	assert.equal(thinking_budget('max', { high: 4096 }), 4096);
});
