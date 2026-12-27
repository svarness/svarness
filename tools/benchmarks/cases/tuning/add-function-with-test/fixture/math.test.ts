import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sum } from './math.ts';

test('sums numbers', () => {
	assert.equal(sum([1, 2, 3]), 6);
});
