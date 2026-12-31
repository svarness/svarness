import type { Database } from '../db.ts';
import type { Redact } from './payload.ts';

export type ModelHistory = {
	provider: string;
	model: string;
	turns: number;
	passed: number;
	failed: number;
	reverted: number;
	cost_usd: number;
	duration_ms: number;
};

export function model_history(
	db: Database,
	workspace: string,
	redact: Redact,
) {
	return db
		.prepare<ModelHistory, { $workspace: string }>(
			`WITH requested AS (
				SELECT turn_id, min(provider) AS provider, min(model) AS model
				FROM events WHERE workspace = $workspace AND type = 'request'
				GROUP BY turn_id
				HAVING count(provider) = count(*) AND min(provider) = max(provider)
					AND count(model) = count(*) AND min(model) = max(model)
			)
			SELECT provider, model, count(*) AS turns,
				sum(check_outcome = 'passed') AS passed,
				sum(check_outcome = 'failed') AS failed, sum(reverted) AS reverted,
				sum(cost_usd) AS cost_usd, sum(ended_at - started_at) AS duration_ms
			FROM turn_spans t JOIN requested USING (turn_id)
			WHERE workspace = $workspace
				AND NOT EXISTS (SELECT 1 FROM eval_runs WHERE session_id = t.session_id)
				AND NOT EXISTS (SELECT 1 FROM events WHERE turn_id = t.turn_id AND sequence >= t.events)
			GROUP BY provider, model ORDER BY turns DESC, provider, model`,
		)
		.all({ $workspace: workspace })
		.filter(identified)
		.filter(
			({ provider, model }) =>
				redact(provider) === provider && redact(model) === model,
		);
}

function identified({ provider, model }: ModelHistory) {
	return /^[\w.:-]+$/.test(provider) && /^[\w.:/@+-]+$/.test(model);
}

const checked_turns = (row: ModelHistory) => row.passed + row.failed;

const pass_fraction = (row: ModelHistory) =>
	row.passed / checked_turns(row);

function history_line(row: ModelHistory) {
	const cost = row.cost_usd.toFixed(row.cost_usd < 0.01 ? 4 : 2);
	const seconds = (row.duration_ms / 1000).toFixed(1);
	const turns = row.turns === 1 ? '1 turn' : `${row.turns} turns`;

	return `${row.provider}/${row.model}: ${turns}; checks: ${row.passed} passed, ${row.failed} failed; ${row.reverted} reverted; $${cost}, ${seconds}s total.`;
}

export function model_history_text(
	rows: readonly ModelHistory[],
): string {
	const models = rows.filter(identified);

	const checked = models
		.filter((row) => checked_turns(row) > 0)
		.sort((a, b) => pass_fraction(b) - pass_fraction(a));

	const [first, second] = checked;
	const shown = second ? checked : models;
	const lead = second && pass_fraction(first) > pass_fraction(second);

	const advice = lead
		? `${first.provider}/${first.model} had the highest check pass rate. Tasks may differ.`
		: 'No clear leader from recorded checks.';

	return [
		`Workspace history: ${advice}`,
		...shown.slice(0, 2).map(history_line),
		...(shown.length >= 2
			? ['Compare these models on the same case before switching.']
			: []),
	].join('\n');
}
