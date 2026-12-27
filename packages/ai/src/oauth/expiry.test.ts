import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	absolute_expiry,
	credential_needs_refresh,
	token_expiry,
} from './expiry.ts';

/** A synthetic clock: no test here waits for or reads the real one. */
const NOW = 1_700_000_000_000;

void test('a stored expiry keeps the flow issue skew', () => {
	const hour = 3600_000;

	assert.equal(
		token_expiry('anthropic', 3600, NOW),
		NOW + hour - 5 * 60 * 1000,
	);
	assert.equal(
		token_expiry('radius', 3600, NOW),
		NOW + hour - 60_000,
	);
	assert.equal(token_expiry('openai-codex', 3600, NOW), NOW + hour);
	assert.equal(
		absolute_expiry('github-copilot', NOW + hour),
		NOW + hour - 5 * 60 * 1000,
	);
});

void test('a credential is refreshed once it has the window left', () => {
	const window = 5 * 60 * 1000;

	assert.equal(
		credential_needs_refresh({ expires: NOW + window + 1 }, NOW),
		false,
	);
	assert.equal(
		credential_needs_refresh({ expires: NOW + window }, NOW),
		true,
	);

	// An expiry written with any issue skew is judged by the same window.
	assert.equal(credential_needs_refresh({ expires: NOW }, NOW), true);
	assert.equal(
		credential_needs_refresh(
			{ expires: Number.MAX_SAFE_INTEGER },
			NOW,
		),
		false,
	);
});
