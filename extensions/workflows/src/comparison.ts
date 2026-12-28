import {
	cases,
	dispatch,
	patterns,
	type Attempt,
	type CaseName,
	type Pattern,
	type ScriptedSession,
} from './attempt.ts';
import {
	result_text,
	routed,
	summarize,
	work_metrics,
	type Measurement,
	type Run,
} from './metrics.ts';

type Fixture = {
	session: ScriptedSession;
	check(): Measurement | Promise<Measurement>;
	close(): void | Promise<void>;
};

type Comparison = {
	attempts?: number;
	signal: AbortSignal;
	open: (
		input: Attempt & { signal: AbortSignal },
	) => Fixture | Promise<Fixture>;
};

// SAFETY: CaseName is keyof the cases literal, which has only string keys.
const workloads = Object.keys(cases) as CaseName[];

// SAFETY: Pattern is keyof the patterns literal, which has only string keys.
const setups = Object.keys(patterns) as Pattern[];

function attempt_count(attempts: number) {
	if (!Number.isSafeInteger(attempts) || attempts < 1)
		throw new Error('Expected a positive integer attempt count.');

	return attempts * workloads.length * setups.length;
}

export function preview_comparison(attempts = 1) {
	return [
		`Offline comparison: ${attempt_count(attempts)} attempts (${attempts} per case and setup), no model calls.`,
		'Fresh empty api.txt and docs.txt. Split: write v1. Revision: update both from v1 to v2.',
		...setups.map((pattern) => `${pattern}: ${patterns[pattern]}`),
		'Use the same script, thinking and slot budget across setups. Report available slots per attempt.',
		'Preview only. No sessions, rooms or trials started.',
	].join('\n');
}

async function run_attempt(
	input: Attempt,
	{ open, signal }: Comparison,
): Promise<Run> {
	const started = performance.now();
	let coordination_requests = 0;
	let error: Run['error'];
	let measured: Measurement = { passed: false };
	let fixture: Fixture | undefined;

	try {
		signal.throwIfAborted();
		fixture = await open({ ...input, signal });

		try {
			await dispatch(input, fixture.session, signal, () => {
				signal.throwIfAborted();
				coordination_requests++;
			});
		} catch {
			error = 'dispatch';
		}

		// A failed dispatch can still incur cost. Check the fixture once,
		// never summing a parent total with the same worker requests again.
		signal.throwIfAborted();
		measured = await fixture.check();
	} catch {
		error = fixture ? 'check' : 'setup';
	}

	try {
		await fixture?.close();
	} catch (cause) {
		signal.throwIfAborted();
		throw new Error(
			`Offline teardown failed: ${input.case_name}/${input.pattern} #${input.attempt}`,
			{ cause },
		);
	}

	signal.throwIfAborted();

	const {
		work,
		cost_usd,
		concurrency,
		interventions,
		worker_requests,
	} = measured;

	const route = work && routed(input, work);

	if (route === false) error ??= 'routing';

	return {
		...input,
		cost_usd,
		concurrency,
		interventions,
		worker_requests,
		error,
		routed: route,
		passed: !error && measured.passed && route === true,
		duration_ms: performance.now() - started,
		coordination_requests,
		...(work && work_metrics(work)),
	};
}

// Integration callers supply one fresh offline host per attempt, never a live chat.
export async function compare_offline(options: Comparison) {
	const { attempts = 1 } = options;
	attempt_count(attempts);
	const runs: Run[] = [];

	for (const case_name of workloads) {
		for (let attempt = 1; attempt <= attempts; attempt++) {
			for (const pattern of setups) {
				const input = {
					pattern,
					case_name,
					attempt,
					expected: cases[case_name],
				};

				runs.push(await run_attempt(input, options));
			}
		}
	}

	const summaries = summarize(runs);

	const errors = runs.flatMap((r) =>
		r.error
			? [
					`${r.case_name}/${r.pattern} #${r.attempt}: ${r.error} failed`,
				]
			: [],
	);

	return {
		runs,
		summaries,
		text: [result_text(summaries), ...errors].join('\n'),
	};
}
