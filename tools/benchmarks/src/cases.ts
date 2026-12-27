import { eval_workspace } from '@svarness/eval-case/testing';
import {
	done,
	writes,
	type ScriptStep,
} from '@svarness/eval/testing';
import type { Benchmark } from './benchmark.ts';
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

export function steps(solution: Benchmark['solution']): ScriptStep[] {
	return 'files' in solution
		? [writes(...Object.entries(solution.files)), done]
		: [{ type: 'text', text: solution.reply }];
}
