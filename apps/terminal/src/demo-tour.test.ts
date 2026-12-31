import {
	numbered_step,
	tour,
	worded_step,
} from '@svarness/app/demo/tour';
import { expect, test } from 'vite-plus/test';

test('steps past nine are matched by number, "step N" and phrase', () => {
	expect(tour.length).toBeGreaterThan(9);
	expect(numbered_step(String(tour.length))).toBe(tour.length);
	expect(numbered_step(`Step ${tour.length}.`)).toBe(tour.length);
	expect(numbered_step('step 10)')).toBe(10);
	expect(numbered_step(String(tour.length + 1))).toBeUndefined();
	expect(numbered_step('0')).toBeUndefined();
	expect(numbered_step('1 2')).toBeUndefined();

	for (const [i, step] of tour.entries()) {
		expect(worded_step(step.phrase)).toBe(i + 1);
		expect(worded_step(step.title)).toBe(i + 1);
	}
});
