import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shipping_body, shipping_subject } from './shipping.ts';

test('subject says shipped', () => {
	assert.equal(
		shipping_subject({ id: 7, status: 'shipped' }),
		'Order shipped',
	);
});

test('body names the order', () => {
	assert.ok(shipping_body({ id: 7 }).includes('Order 7'));
});
