import { createHash } from 'node:crypto';
import * as v from 'valibot';
import { source } from './models-dev.ts';
import type { ReviewRow } from './review.ts';

const text = v.pipe(v.string(), v.nonEmpty());
const identity = { key: text, fingerprint: text };
const report = v.object({ findings: v.array(v.object(identity)) });

const decisions = v.object({
	accepted: v.array(v.object({ ...identity, reason: text })),
});

type Finding = v.InferOutput<typeof report>['findings'][number];

type Topic = 'price' | 'limit' | 'review';

function topic(field: string): Topic {
	if (field.startsWith('cost.')) return 'price';

	if (field === 'contextWindow' || field === 'maxTokens')
		return 'limit';

	return 'review';
}

// Key by identity, not position. Fingerprint both sides of a difference so
// a change to the bundled value also invalidates a previous decision.
function findings(rows: ReviewRow[]) {
	const result: (Finding & { topic: Topic })[] = [];

	for (const row of rows) {
		function add<T>(
			kind: string,
			id: string,
			field: string,
			value: T,
		) {
			const key = [kind, row.id, id, field].join('|');

			const fingerprint = createHash('sha256')
				.update(JSON.stringify(value))
				.digest('hex');

			result.push({ key, fingerprint, topic: topic(field) });
		}

		for (const model of row.added)
			add('added', model.id, 'new', model);

		for (const model of row.flagged)
			add('flag', model.id, 'flags', model);

		for (const id of row.missing) add('missing', id, 'missing', id);

		for (const model of row.changed)
			for (const field of model.fields)
				add('changed', model.id, field.field, field);
	}

	return result;
}

function by_key(items: Finding[]) {
	return new Map(items.map((item) => [item.key, item.fingerprint]));
}

export function compare(
	rows: ReviewRow[],
	previous_json?: string,
	accepted_json?: string,
) {
	const previous =
		previous_json === undefined
			? []
			: v.parse(report, JSON.parse(previous_json)).findings;

	const accepted =
		accepted_json === undefined
			? []
			: v.parse(decisions, JSON.parse(accepted_json)).accepted;

	const before = by_key(previous);
	const known = by_key(accepted);
	const today = findings(rows);
	const current = by_key(today);

	const stale = accepted.filter(
		(item) => current.get(item.key) !== item.fingerprint,
	);

	const resolved = previous.filter((item) => !current.has(item.key));

	const counts = {
		new: 0,
		changed: 0,
		recurring: 0,
		accepted: 0,
		stale: stale.length,
		resolved: resolved.length,
	};

	function status({ key, fingerprint }: Finding) {
		if (known.get(key) === fingerprint) return 'accepted';

		if (!before.has(key)) return 'new';

		return before.get(key) === fingerprint ? 'recurring' : 'changed';
	}

	const items = today.map((item) => {
		const state = status(item);
		counts[state]++;

		return { ...item, status: state };
	});

	return {
		previous: previous_json !== undefined,
		counts,
		items,
		resolved,
		stale,
	};
}

export function render_summary(
	rows: ReviewRow[],
	delta: ReturnType<typeof compare>,
	digest: string,
) {
	const { counts, items } = delta;

	const lines = [
		'# models.dev chat catalog review',
		'',
		`[Source](${source}) · SHA-256: \`${digest}\``,
		'',
		delta.previous
			? 'Changes since the previous review.'
			: 'First review: all outstanding differences are new.',
		`${counts.new} new · ${counts.changed} changed · ${counts.resolved} resolved · ${counts.recurring} recurring · ${counts.accepted} accepted`,
		'',
	];

	if (counts.stale)
		lines.push(
			`${counts.stale} accepted differences no longer match. See delta.stale in report.json.`,
			'',
		);

	for (const group of ['price', 'limit', 'review'] as const) {
		const active = items.filter(
			(item) =>
				item.topic === group &&
				(item.status === 'new' || item.status === 'changed'),
		);

		if (!active.length) continue;

		const title = {
			price: 'Prices',
			limit: 'Token limits',
			review: 'Model and capability review',
		}[group];

		lines.push(`## ${title} (${active.length})`, '');

		for (const item of active.slice(0, 15)) {
			// Keep untrusted feed content out of Markdown and the action log.
			const label = item.key
				.replace(/[^a-zA-Z0-9._/|+~-]/g, '_')
				.slice(0, 200);

			lines.push(`- ${item.status}: \`${label}\``);
		}

		if (active.length > 15)
			lines.push(`- ${active.length - 15} more in report.json`);
		lines.push('');
	}

	lines.push(
		'## Current coverage',
		'',
		'| Provider | Matched / bundled | Candidates | Changed | Flagged | Missing |',
		'| --- | ---: | ---: | ---: | ---: | ---: |',
	);

	for (const row of rows) {
		const matched = row.covered ? row.matched : 'unmapped';
		lines.push(
			`| ${row.id} | ${matched} / ${row.total} | ${row.added.length} | ${row.changed.length} | ${row.flagged.length} | ${row.missing.length} |`,
		);
	}

	lines.push(
		'',
		'No catalog writes. Missing IDs are not removals. See report.json for exact keys and values.',
		'',
	);

	return lines.join('\n');
}
