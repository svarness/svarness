import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cart_share } from './cart.ts';

test('splits a cart total in cents', () => {
	assert.equal(cart_share(250, 4), 63);
	assert.equal(cart_share(249, 4), 62);
});

test('splits a refund without losing a cent', () => {
	assert.equal(cart_share(-250, 4), -63);
	assert.equal(cart_share(-249, 4), -62);
});
