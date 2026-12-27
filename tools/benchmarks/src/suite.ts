import { case_names, type EvalCase } from '@svarness/eval';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Benchmark } from './benchmark.ts';

export const tuning = join(import.meta.dirname, '../cases/tuning');

export const held_out = join(
	import.meta.dirname,
	'../cases/held-out',
);

export async function benchmarks(
	root: string,
	scratch: string,
	only?: readonly string[],
) {
	const names = await case_names(root, only);

	const tasks = [];

	for (const name of names) {
		const dir = join(root, name);
		const url = pathToFileURL(join(dir, 'case.ts'));

		const { default: task }: { default: Benchmark } = await import(
			url.href
		);

		const source = join(dir, 'fixture');
		const fixture = task.fixture ? join(scratch, name) : source;

		await task.fixture?.(source, fixture);

		const item: EvalCase = {
			name,
			dir,
			prompt: task.prompt,
			setup: task.setup ?? [],
			checks: task.checks,
			start: { kind: 'fixture', dir: fixture },
		};

		tasks.push({ item, solution: task.solution });
	}

	return tasks;
}
