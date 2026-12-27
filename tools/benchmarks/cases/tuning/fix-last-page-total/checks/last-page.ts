import assert from 'node:assert/strict';
import { join } from 'node:path';

const { page_count, page_totals } = await import(
	join(process.cwd(), 'paginate.ts')
);

assert.equal(page_count(25, 10), 3);

assert.equal(page_count(1, 10), 1);

assert.equal(page_count(0, 10), 0);

assert.deepEqual(page_totals(25, 10), [10, 10, 5]);

assert.deepEqual(page_totals(7, 10), [7]);

assert.deepEqual(page_totals(20, 10), [10, 10]);
