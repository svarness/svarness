import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invoice_share } from './invoice.ts';

test('splits an invoice total', () => {
	assert.equal(invoice_share(250, 4), 63);
	assert.equal(invoice_share(1035, 3), 345);
	assert.equal(invoice_share(1001, 4), 250);
});

test('splits a credit note', () => {
	assert.equal(invoice_share(-250, 4), -63);
	assert.equal(invoice_share(-249, 4), -62);
});
