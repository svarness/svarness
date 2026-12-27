import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bound, format_price } from './utils.ts';

test('bounds', () => {
	assert.equal(bound(5, 0, 3), 3);
});

test('formats a price', () => {
	assert.equal(format_price(1999), '$19.99');
});
