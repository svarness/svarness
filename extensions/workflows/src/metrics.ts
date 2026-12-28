import { roles, type Attempt } from './attempt.ts';

export type Work = {
	actor: string;
	unit: string;
	revision: string;
	review?: boolean;
	start_ms?: number;
	end_ms?: number;
};

export type Measurement = {
	passed: boolean;
	cost_usd?: number;
	interventions?: number;
	worker_requests?: number;
	work?: readonly Work[];
	concurrency?: number;
};

// A final file alone cannot prove who handled either revision.
export function routed(
	{ pattern, expected }: Attempt,
	work: readonly Work[],
) {
	const writes = work.filter((row) => !row.review);

	return roles.every((role) => {
		const actor =
			pattern === 'solo'
				? 'solo'
				: pattern === 'hierarchy'
					? role + '/worker'
					: role;

		const unit = writes.filter((row) => row.unit === role + '.txt');

		if (unit.some((row) => row.actor !== actor)) return false;
		const revisions = new Set(unit.map((row) => row.revision));

		return revisions.has('v1') && revisions.has(expected);
	});
}

// A repeat is another implementation of the same unit at the same
// revision, not an independent review or a response to a new decision.
export function work_metrics(work: readonly Work[]) {
	const seen = new Set<string>();
	let duplicates = 0;
	let overlap: boolean | undefined = false;

	const intervals: { actor: string; start: number; end: number }[] =
		[];

	for (const row of work) {
		if (row.review) continue;
		const key = JSON.stringify([row.unit, row.revision]);

		if (seen.has(key)) duplicates++;
		seen.add(key);
		const { actor, start_ms: start, end_ms: end } = row;

		if (start === undefined || end === undefined) {
			if (!overlap) overlap = undefined;
			continue;
		}

		if (
			intervals.some(
				(other) =>
					other.actor !== actor &&
					Math.max(start, other.start) < Math.min(end, other.end),
			)
		)
			overlap = true;
		intervals.push({ actor, start, end });
	}

	return { duplicates, overlap };
}

export type Run = Attempt &
	Omit<Measurement, 'work'> & {
		duration_ms: number;
		coordination_requests: number;
		duplicates?: number;
		overlap?: boolean;
		routed?: boolean;
		error?: 'setup' | 'dispatch' | 'check' | 'routing';
	};

function total(values: readonly (number | undefined)[]) {
	let sum = 0;

	for (const value of values) {
		if (value === undefined || !Number.isFinite(value))
			return undefined;
		sum += value;
	}

	return sum;
}

export function summarize(runs: Run[]) {
	const rows = Map.groupBy(
		runs,
		(r) => `${r.case_name}/${r.pattern}`,
	);

	return Array.from(rows, ([setup, group]) => {
		const passed = group.filter((r) => r.passed).length;
		const cost = total(group.map((r) => r.cost_usd));
		const capacity = new Set(group.map((r) => r.concurrency));

		return {
			setup,
			attempts: group.length,
			passed,
			pass_rate: passed / group.length,
			errors: group.filter((r) => r.error).length,
			missing_routes: group.filter((r) => r.routed === undefined)
				.length,
			mean_duration_ms:
				group.reduce((n, r) => n + r.duration_ms, 0) / group.length,
			cost_usd: cost,
			cost_per_pass_usd:
				passed && cost !== undefined ? cost / passed : undefined,
			duplicates: total(group.map((r) => r.duplicates)),
			coordination_requests: total(
				group.map((r) => r.coordination_requests),
			),
			worker_requests: total(group.map((r) => r.worker_requests)),
			interventions: total(group.map((r) => r.interventions)),
			concurrency:
				capacity.size === 1 ? group[0].concurrency : undefined,
			overlapped: total(
				group.map((r) =>
					r.overlap === undefined ? undefined : Number(r.overlap),
				),
			),
		};
	});
}

export function result_text(summaries: ReturnType<typeof summarize>) {
	const value = (n?: number) =>
		n === undefined ? 'unknown' : String(n);

	const price = (n?: number) =>
		n === undefined ? 'unknown' : '$' + n.toFixed(4);

	return [
		'Offline scripts only, not model evidence. Pass requires checked output and routing. Cost includes failed attempts.',
		...summaries.map((s) => {
			const stats = [
				[
					`${s.passed}/${s.attempts} passed (${(s.pass_rate * 100).toFixed(1)}%)`,
					`${s.errors} errors`,
					`routing unknown ${s.missing_routes}`,
				].join('  '),
				[
					`${s.mean_duration_ms.toFixed(1)} ms/attempt`,
					`cost ${price(s.cost_usd)}`,
					`cost/pass ${price(s.cost_per_pass_usd)}`,
				].join('  '),
				[
					`slots ${value(s.concurrency)}`,
					`attempts with overlap ${value(s.overlapped)}`,
					`duplicates ${value(s.duplicates)}`,
				].join('  '),
				[
					`coordinator calls ${s.coordination_requests}`,
					`worker calls ${value(s.worker_requests)}`,
					`interventions ${value(s.interventions)}`,
				].join('  '),
			].join(' │ ');

			return `${s.setup}: ${stats}`;
		}),
	].join('\n');
}
