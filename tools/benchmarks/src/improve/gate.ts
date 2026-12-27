import {
	compare,
	comparison_text,
	type Results,
} from '@svarness/eval';

export type GateStep = {
	name: string;
	passed: boolean;
	detail: string;
};

function check_passes(results: Results, model: string) {
	const passes = new Map<string, number>();

	for (const run of results.runs) {
		if (run.model !== model) continue;

		for (const check of run.checks) {
			const key = `${run.case}/${check.name}`;
			passes.set(
				key,
				(passes.get(key) ?? 0) + (check.passed ? 1 : 0),
			);
		}
	}

	return passes;
}

const all_pass_count = (results: Results, model: string) =>
	results.runs.filter((run) => run.model === model && run.passed)
		.length;

export function tuning_gate(
	baseline: Results,
	candidate: Results,
	model: string,
): GateStep {
	const before = all_pass_count(baseline, model);
	const after = all_pass_count(candidate, model);
	const old_passes = check_passes(baseline, model);
	const new_passes = check_passes(candidate, model);

	const regressed = [...old_passes].flatMap(([key, count]) =>
		(new_passes.get(key) ?? 0) < count ? [key] : [],
	);

	const passed = after > before && !regressed.length;
	const counts = `all-pass ${before} → ${after}`;

	return {
		name: `tuning suite on ${model}`,
		passed,
		detail: regressed.length
			? `${counts}; fewer passes on ${regressed.join(', ')}`
			: counts,
	};
}

export function not_worse_gate(
	name: string,
	baseline: Results,
	candidate: Results,
): GateStep {
	const result = compare(baseline, candidate);

	return {
		name,
		passed: result.none_worse,
		detail: comparison_text(result),
	};
}

export type EvalFailure = {
	case: string;
	attempt: number;
	model: string;
	session_id?: string;
	failed_checks: string[];
	error?: string;
};

export function failures_of(results: Results): EvalFailure[] {
	return results.runs
		.filter((run) => !run.passed)
		.map((run) => ({
			case: run.case,
			attempt: run.attempt,
			model: run.model,
			...(run.session_id && { session_id: run.session_id }),
			failed_checks: run.checks
				.filter((check) => !check.passed)
				.map((check) => check.name),
			...(run.error && { error: run.error }),
		}));
}

export const results_cost = (results: Results) =>
	results.runs.reduce((sum, run) => sum + run.cost_usd, 0);
