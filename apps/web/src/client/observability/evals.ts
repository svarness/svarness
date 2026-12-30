import type { EvalAttempt, EvalReport } from '@svarness/domain';

export const eval_cost = (usd?: number) =>
	usd === undefined || usd <= 0
		? '—'
		: `$${usd.toFixed(usd < 0.01 ? 6 : 4)}`;

export const eval_date = (time: number) =>
	new Date(time).toISOString().slice(0, 19).replace('T', ' ') +
	' UTC';

export function eval_cases(runs: EvalAttempt[]) {
	return [...Map.groupBy(runs, (run) => run.case)]
		.map(([name, attempts]) => {
			const failures = attempts.filter((row) => !row.passed);

			const mixed = [
				...Map.groupBy(attempts, (row) => row.model).values(),
			].some(
				(group) =>
					group.some((row) => row.passed) &&
					group.some((row) => !row.passed),
			);

			return { name, attempts, failures, mixed };
		})
		.sort(
			(a, b) =>
				b.failures.length - a.failures.length ||
				a.name.localeCompare(b.name),
		);
}

function checks(rows: EvalAttempt[]) {
	return new Set(
		rows.flatMap((row) => row.checks.map((check) => check.name)),
	);
}

const missing = (a: Set<string>, b: Set<string>) =>
	[...a].filter((name) => !b.has(name));

export function compare_evals(before: EvalReport, after: EvalReport) {
	const a = Map.groupBy(before.runs, (row) => row.case);
	const b = Map.groupBy(after.runs, (row) => row.case);
	const changes: string[] = [];

	const outcomes: {
		name: string;
		model: string;
		from: number;
		to: number;
		attempts: number;
	}[] = [];

	const models = new Set(before.models.map((row) => row.model));
	const next = new Set(after.models.map((row) => row.model));
	const shared = [...models].filter((model) => next.has(model));

	const unmatched = [
		...missing(models, next),
		...missing(next, models),
	];

	for (const name of new Set([...a.keys(), ...b.keys()])) {
		const left = a.get(name);
		const right = b.get(name);

		if (!left || !right) {
			changes.push(
				`${name}: only in ${left ? 'baseline' : 'selected run'}`,
			);
			continue;
		}

		const old_checks = checks(left);
		const new_checks = checks(right);

		const delta = [
			...missing(old_checks, new_checks).map((check) => `− ${check}`),
			...missing(new_checks, old_checks).map((check) => `+ ${check}`),
		];

		if (delta.length) changes.push(`${name}: ${delta.join(' · ')}`);

		for (const model of shared) {
			const prior = left.filter((row) => row.model === model);
			const current = right.filter((row) => row.model === model);

			if (prior.length !== current.length) {
				changes.push(
					`${name} · ${model}: ${prior.length} → ${current.length} attempts`,
				);
				continue;
			}

			const from = prior.filter((row) => row.passed).length;
			const to = current.filter((row) => row.passed).length;

			if (from !== to)
				outcomes.push({
					name,
					model,
					from,
					to,
					attempts: current.length,
				});
		}
	}

	let warning = '';

	if (!shared.length)
		warning = 'No model or strategy appears in both runs.';
	else if (changes.length)
		warning = 'Cases, checks or attempts differ.';
	else if (!before.suite_hash || !after.suite_hash)
		warning =
			'Missing suite fingerprint. Matching case names alone do not verify the same tests.';
	else if (before.suite_hash !== after.suite_hash)
		warning = 'Suite fingerprints differ.';

	return {
		warning,
		changes,
		unmatched,
		outcomes: warning ? [] : outcomes,
	};
}
