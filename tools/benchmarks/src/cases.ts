import { load_cases, type EvalCase } from '@svarness/eval';
import { join } from 'node:path';
import { cases_dir, expand_case } from './suite.ts';

const suite = (name: string) =>
	load_cases(join(cases_dir, name), undefined, expand_case);

export const cases = [
	...(await suite('tuning')),
	...(await suite('held-out')),
];

export function named(name: string): EvalCase {
	const found = cases.find((item) => item.name === name);

	if (!found) throw new Error('No case ' + name);

	return structuredClone(found);
}
