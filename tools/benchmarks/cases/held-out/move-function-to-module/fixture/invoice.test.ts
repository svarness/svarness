import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invoice_line } from './invoice.ts';

test('writes a line', () => {
	assert.equal(invoice_line('Bolt', 250), 'Bolt: $2.50');
});
