import assert from 'node:assert/strict';
import { test } from 'node:test';
import { find_user, user_label } from './users.ts';

test('finds a user', () => {
	assert.equal(find_user(2)?.name, 'Grace');
});

test('labels a user', () => {
	assert.equal(user_label(1), 'Ada <ada@analytical.example>');
});

test('labels a missing user', () => {
	assert.equal(user_label(9), 'unknown user');
});
