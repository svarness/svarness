import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sale_line } from './report.ts';

test('writes a sale line', () => {
	assert.equal(
		sale_line({
			name: 'Bolt',
			amount: 2.5,
			date: new Date('2026-01-02T00:00:00Z'),
		}),
		'Bolt on 2026-01-02',
	);
});
