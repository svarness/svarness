import type {
	EvalAttempt,
	EvalReport,
	ObservabilityRange,
} from '@svarness/domain';
import {
	redaction_snapshot,
	type ObservabilityStore,
	type Redact,
} from '@svarness/observability';
import { realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { summarize_runs, type RunRecord } from './results.ts';
import { project_results, saved_reports } from './saved.ts';

function attempt(
	run: RunRecord,
	traces: Set<string>,
	mask: Redact,
): EvalAttempt {
	return {
		case: mask(run.case),
		model: mask(run.model),
		attempt: run.attempt,
		passed: run.passed,
		checks: run.checks.map((check) => ({
			...check,
			name: mask(check.name),
		})),
		cost_usd: run.cost_usd,
		duration_ms: run.duration_ms,
		input_tokens: run.input_tokens,
		output_tokens: run.output_tokens,
		rounds: run.rounds,
		...(run.error && { error: mask(run.error) }),
		...(run.session_id &&
			traces.has(run.session_id) && { session_id: run.session_id }),
	};
}

/** Only saved outcomes establish pass/fail. An event log can outlive the file or vice versa. */
export async function eval_reports(
	workspace: string,
	range: ObservabilityRange,
	log?: Pick<ObservabilityStore, 'eval_sessions' | 'redact'>,
): Promise<EvalReport[]> {
	const root = await realpath(workspace);
	const reports: EvalReport[] = [];

	const mask: Redact = log
		? redaction_snapshot(log.redact)
		: (text) => text;

	let traces: Set<string> | undefined;

	for (const dir of [
		project_results(root),
		join(root, 'eval-results'),
	]) {
		for await (const { file, results, time } of saved_reports(dir)) {
			if (
				time < range.from ||
				time >= range.to ||
				!results.runs.length
			)
				continue;

			const available = (traces ??=
				log?.eval_sessions() ?? new Set<string>());

			reports.push({
				file: mask(relative(root, join(dir, file))),
				started_at: time,
				suite_hash: results.suite_hash && mask(results.suite_hash),
				skill: results.skill && mask(results.skill.name),
				thinking: results.thinking && mask(results.thinking),
				models: summarize_runs(results.runs).map((row) => ({
					...row,
					model: mask(row.model),
				})),
				runs: results.runs.map((run) =>
					attempt(run, available, mask),
				),
			});
		}
	}

	return reports.sort(
		(a, b) =>
			b.started_at - a.started_at || a.file.localeCompare(b.file),
	);
}
