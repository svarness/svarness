import assert from 'node:assert/strict';
import { test } from 'node:test';
import { format_range } from './format.ts';

test('labels a range', () => {
	assert.equal(format_range(2, 10, 25), '11-20 of 25');
});

test('stops at the last item', () => {
	assert.equal(format_range(3, 10, 25), '21-25 of 25');
});
