import assert from 'node:assert/strict';
import { test } from 'node:test';
import { order_body, order_subject } from './orders.ts';

test('subject confirms the order', () => {
	assert.equal(
		order_subject({ id: 7, status: 'confirmed' }),
		'Order confirmed',
	);
});

test('body names the order', () => {
	assert.ok(order_body({ id: 7 }).includes('order 7'));
});
