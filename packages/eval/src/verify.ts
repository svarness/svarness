import { error_text } from '@svarness/core';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { EvalCase } from './cases.ts';
import { run_case, type CaseOracle, type RunOptions } from './run.ts';

export type VerifyReport = {
	ok: boolean;
	text: string;
};

const is_file = async (path: string) =>
	(await stat(path).catch(() => undefined))?.isFile() ?? false;

async function load_oracle(
	dir: string,
): Promise<CaseOracle | undefined> {
	const patch = join(dir, 'solution.patch');
	const reply = join(dir, 'solution.reply.txt');
	const [has_patch, has_reply] = await Promise.all([
		is_file(patch),
		is_file(reply),
	]);

	if (!has_patch && !has_reply) return undefined;

	return {
		...(has_patch && { patch }),
		...(has_reply && { reply: await readFile(reply, 'utf8') }),
	};
}

async function verify_case(
	eval_case: EvalCase,
	options: RunOptions,
): Promise<{ ok: boolean; status: string }> {
	try {
		const { checks } = await run_case(eval_case, options);
		const failed = checks.filter((check) => !check.passed);
		const errors = failed.filter((check) => check.exit_code === null);

		if (errors.length)
			return {
				ok: false,
				status: `error: could not start or finish: ${errors.map((check) => check.name).join(', ')}`,
			};

		if (!failed.length)
			return { ok: false, status: 'all checks already pass' };

		const start_failed = failed.map((check) => check.name).join(', ');
		const oracle = await load_oracle(eval_case.dir);

		if (!oracle)
			return { ok: true, status: `fails at start: ${start_failed}` };

		try {
			const result = await run_case(
				eval_case,
				options,
				undefined,
				oracle,
			);

			const oracle_failed = result.checks.filter(
				(check) => !check.passed,
			);

			const oracle_errors = oracle_failed.filter(
				(check) => check.exit_code === null,
			);

			if (oracle_errors.length)
				return {
					ok: false,
					status: `oracle error: could not start or finish: ${oracle_errors.map((check) => check.name).join(', ')}`,
				};

			if (oracle_failed.length)
				return {
					ok: false,
					status: `oracle failed: ${oracle_failed.map((check) => check.name).join(', ')}`,
				};

			return {
				ok: true,
				status: `ok (fails at start: ${start_failed})`,
			};
		} catch (error) {
			options.signal?.throwIfAborted();

			return {
				ok: false,
				status: `oracle error: ${error_text(error).split('\n', 1)[0]}`,
			};
		}
	} catch (error) {
		options.signal?.throwIfAborted();

		return {
			ok: false,
			status: `error: ${error_text(error).split('\n', 1)[0]}`,
		};
	}
}

export async function verify_cases(
	cases: readonly EvalCase[],
	options: RunOptions,
): Promise<VerifyReport> {
	const lines: string[] = [];
	let ok = true;

	for (const eval_case of cases) {
		const result = await verify_case(eval_case, options);
		if (!result.ok) ok = false;
		lines.push(
			`${eval_case.name}: ${result.status}`.replace(/[\r\n]+/g, ' '),
		);
	}

	options.signal?.throwIfAborted();

	return { ok, text: lines.join('\n') };
}
