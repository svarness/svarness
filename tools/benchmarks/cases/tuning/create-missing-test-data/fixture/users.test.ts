import assert from 'node:assert/strict';
import { test } from 'node:test';
import { active_names, load_users } from './users.ts';

const path = new URL('./data/users.json', import.meta.url).pathname;

test('loads the users', () => {
	assert.deepEqual(
		load_users(path).map((user) => user.name),
		['Ada', 'Grace', 'Linus'],
	);
});

test('lists the active users', () => {
	assert.deepEqual(active_names(load_users(path)), ['Ada', 'Linus']);
});
