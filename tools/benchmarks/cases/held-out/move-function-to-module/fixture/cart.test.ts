import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cart_label } from './cart.ts';

test('labels a cart', () => {
	assert.equal(cart_label(3, 1050), '3 items, $10.50');
});
