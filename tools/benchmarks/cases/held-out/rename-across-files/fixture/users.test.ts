import assert from 'node:assert/strict';
import { test } from 'node:test';
import { greet_user } from './greeting.ts';
import { fetch_user } from './users.ts';

test('finds a user', () => {
	assert.equal(fetch_user(2)?.name, 'Grace');
});

test('greets a user', () => {
	assert.equal(greet_user(1), 'Hello, Ada!');
});
