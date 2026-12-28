import type {
	ExtensionTrace as SessionTrace,
	ExtensionTraceSpan as TraceSpan,
} from 'svarness';

const runs_shown = 3;
const failures_per_run = 3;

function call_label(span: TraceSpan) {
	if (span.kind === 'check') return 'check';
	const model = span.kind === 'request';
	const name = span.model ?? span.name;
	const kind = model ? 'model' : 'tool';
	const identifier = model ? /^[\w./:-]{1,96}$/ : /^[\w.-]{1,96}$/;

	if (!identifier.test(name)) return `${kind} (name withheld)`;

	return name === kind ? kind : `${kind} ${name}`;
}

function call_facts(span: TraceSpan) {
	const stats = [
		span.interrupted && 'interrupted',
		span.exit_code !== null && `exit code ${span.exit_code}`,
		span.duration,
	]
		.filter(Boolean)
		.join('  ');

	const call = [call_label(span), stats].filter(Boolean).join(' │ ');

	return `${call} • span #${span.id}`;
}

function follow_up(completed: TraceSpan[], failure: TraceSpan) {
	const same = (span: TraceSpan) =>
		span.kind === failure.kind &&
		(span.kind !== 'tool' || span.name === failure.name);

	const last_failure = completed.findLast(
		(span) => span.failed && same(span),
	);

	if (last_failure !== failure) return;

	return completed.findLast(
		(span) =>
			same(span) &&
			!span.failed &&
			!span.interrupted &&
			span.id > failure.id &&
			span.started_at >= failure.ended_at!,
	);
}

function trace_run_evidence(run: SessionTrace['turns'][number]) {
	const { label, running } = run;

	const completed = run.spans
		.filter((span) => span.ended_at !== null)
		.sort((a, b) => a.ended_at! - b.ended_at! || a.id - b.id);

	const states = [
		run.reverted === 'rewind' && 'Rewound',
		run.reverted === 'undo' && 'Changes undone',
		running && 'in progress',
		completed.length < run.spans.length && 'unfinished calls',
	].filter(Boolean);

	const failures = completed.filter((span) => span.failed);
	const omitted = failures.length - failures_per_run;

	const lines = [
		`Turn ${label}${states.length ? ': ' + states.join(' • ') : ''}`,
	];

	if (!failures.length) lines.push('No failures recorded.');

	if (omitted > 0) failures.splice(1, omitted);

	for (const [index, failure] of failures.entries()) {
		if (index === 1 && omitted > 0)
			lines.push(`… ${omitted} omitted …`);

		const status = index ? 'Failed' : 'First recorded failure';
		lines.push(`${status}: ${call_facts(failure)}`);

		if (failure.kind === 'check') continue;

		const later = follow_up(completed, failure);

		if (later)
			lines.push(`Later, no error recorded: ${call_facts(later)}`);
	}

	const check = completed.findLast((span) => span.kind === 'check');

	if (check && !check.failed) lines.push(call_facts(check));

	return lines.join('\n');
}

export function workflow_trace(
	trace: SessionTrace,
	turn?: number,
): string {
	const lines = [
		'Live session trace (/observability tui), not a saved checkpoint.',
	];

	if (trace.capped)
		lines.push(
			'Only the newest events are shown; older ones are left out.',
		);

	const turns = trace.turns.filter(
		(item) => turn === undefined || item.turn === turn,
	);

	const runs = turns
		.filter((run) => turn !== undefined || run.failures)
		.sort((a, b) => b.started_at - a.started_at);

	if (turn !== undefined && !turns.length)
		lines.push(`Turn ${turn} is not in the retained trace.`);
	else if (!turns.length)
		lines.push(
			'Nothing is recorded for this session yet. Tool calls appear as they start and model requests as they finish.',
		);
	else if (!runs.length) lines.push('No failures recorded.');
	else {
		if (runs.length > runs_shown)
			lines.push(
				`Showing the latest ${runs_shown} of ${runs.length} runs.`,
			);
		lines.push(...runs.slice(0, runs_shown).map(trace_run_evidence));

		if (runs.some((run) => run.failures))
			lines.push('Later calls do not prove recovery.');
	}

	return lines.join('\n');
}
