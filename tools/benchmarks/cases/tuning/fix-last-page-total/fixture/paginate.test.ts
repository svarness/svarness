import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page_count, page_items, page_totals } from './paginate.ts';

test('counts full pages', () => {
	assert.equal(page_count(20, 10), 2);
});

test('slices a page', () => {
	assert.deepEqual(page_items([1, 2, 3, 4, 5], 2, 2), [3, 4]);
});

test('totals for full pages', () => {
	assert.deepEqual(page_totals(20, 10), [10, 10]);
});
