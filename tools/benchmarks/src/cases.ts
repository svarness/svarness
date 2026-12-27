import { eval_workspace } from '@svarness/eval-case/testing';
import { benchmarks, held_out, tuning } from './suite.ts';

const { scratch } = await eval_workspace();

export const cases = [
	...(await benchmarks(tuning, scratch)),
	...(await benchmarks(held_out, scratch)),
];

export function named(name: string) {
	const found = cases.find(({ item }) => item.name === name);

	if (!found) throw new Error('No case ' + name);

	return found;
}
