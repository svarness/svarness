import type { ReplyInput } from '@svarness/domain';
import { eval_workspace } from '@svarness/eval-case/testing';
import { open_observability } from '@svarness/observability';
import { open_database } from '@svarness/sqlite';
import { expect, test } from 'vite-plus/test';
import type { EvalCase } from '../cases.ts';
import {
	default_run_options,
	run_all,
	run_attempt,
	type ModelSource,
} from '../run.ts';
import {
	done,
	scripted_source,
	writes,
	type ScriptStep,
} from '../scripted.ts';
import type { ActiveStep } from './turn.ts';

const { scratch } = await eval_workspace();

const task: EvalCase = {
	name: 'answer',
	dir: scratch,
	start: { kind: 'fixture', dir: scratch },
	prompt: 'Write the answer.',
	setup: [],
	checks: [
		{ name: 'answer exists', argv: ['test', '-f', 'answer'] },
		{
			name: 'correct value',
			argv: ['sh', '-c', 'echo private-output; grep -qx 42 answer'],
		},
	],
};

function team(...strategy: ActiveStep[]): ModelSource {
	return { ...scripted_source('team', []), strategy };
}

function step(role: ActiveStep['role'], ...script: ScriptStep[]) {
	const model = `script/${role}`;
	const inputs: ReplyInput[] = [];

	const source: ModelSource = {
		name: model,
		create(tools) {
			const agent = scripted_source(model, script).create(tools);

			return {
				reply(input) {
					inputs.push(input);

					return agent.reply(input);
				},
			};
		},
	};

	return { role, model, source, inputs };
}

const report = (text: string): ScriptStep => ({ type: 'text', text });
const draft = () => step('implement', writes(['answer', '41']), done);
const stamp = writes(['reviewed', 'yes']);

test('cancellation stops the active request, later roles and further attempts', async () => {
	const controller = new AbortController();
	const reason = new Error('Stopped by user');
	const requests: AbortSignal[] = [];
	const review = step('review', done);
	const implement = step('implement');

	implement.source.create = () => ({
		async reply({ signal }) {
			requests.push(signal);
			controller.abort(reason);
			signal.throwIfAborted();
		},
	});

	const result = run_all([task], [team(implement, review)], 2, {
		...default_run_options,
		signal: controller.signal,
	});

	await expect(result).rejects.toBe(reason);
	expect(requests.map((signal) => signal.aborted)).toEqual([true]);
	expect(review.inputs).toHaveLength(0);
});

test('roles share files, not conversations or permissions; a passing review is checked once', async () => {
	const plan = step('plan', report('Use arithmetic.'));
	const implement = step('implement', writes(['answer', '42']), done);
	const review = step('review', stamp, report('Approved'));
	const rescue = step('rescue', done);

	const source = team(
		{ ...plan, instructions: 'Private note.' },
		{ ...implement, tools: 'edit' },
		review,
		rescue,
	);

	const once = {
		name: 'reviewed once',
		argv: [
			'sh',
			'-c',
			'mkdir checked && test -f reviewed && grep -qx Approved "$SVARNESS_EVAL_REPLY"',
		],
	};

	const record = await run_attempt(
		{ ...task, checks: [...task.checks, once] },
		1,
		source,
	);

	expect(record.error).toBeUndefined();
	expect(record.passed).toBe(true);
	expect(rescue.inputs).toHaveLength(0);

	const [first, second, third] = [plan, implement, review].map(
		({ inputs }) => inputs[0],
	);

	for (const input of [first, second, third]) {
		expect(input.messages).toHaveLength(1);
		expect(input.messages[0].text).toContain(task.prompt);
	}

	expect(first.on_change).toBeUndefined();
	expect(first.on_command).toBeUndefined();
	expect(second.on_command).toBeUndefined();
	expect(third.on_command).toBeTypeOf('function');
	expect(first.messages[0].text).toContain('Private note.');
	expect(second.messages[0].text).not.toContain('Private note.');
	expect(second.messages[0].text).toContain('Use arithmetic.');
	expect(third.messages[0].text).not.toContain('Use arithmetic.');
	expect(third.messages[0].text).toContain('Done.');
});

test('rescue gets the review and only failed check names, then the repair is scored', async () => {
	const rescue = step('rescue', writes(['answer', '42']), done);

	const source = team(
		draft(),
		step('review', report('Off by one.')),
		rescue,
	);

	const record = await run_attempt(task, 1, source);

	expect(record.error).toBeUndefined();
	expect(record.passed).toBe(true);
	const prompt = rescue.inputs[0].messages[0].text;
	expect(prompt).toContain('Off by one.');
	expect(prompt).toContain('correct value');
	expect(prompt).not.toMatch(
		/answer exists|private-output|grep|Done\./,
	);
});

test('an unavailable check is not a model failure to rescue', async () => {
	const checks = [{ name: 'missing', argv: ['./absent'] }];
	const source = team(draft(), step('rescue', done));
	const record = await run_attempt({ ...task, checks }, 1, source);

	expect(record.error).toMatch(/rescue skipped/i);
	expect(record.steps).toHaveLength(1);
	expect(record.checks).toEqual([
		{ name: 'missing', passed: false, exit_code: null },
	]);
});

test('a failed review stops the strategy but retains both roles’ usage and trace', async () => {
	using db = open_database(':memory:');
	const store = open_observability(db, { redact: (text) => text });
	const review = step('review', stamp, { type: 'throw' });
	const source = team(draft(), review, step('rescue', done));

	const record = await run_attempt(task, 1, source, {
		...default_run_options,
		observation: { store, eval_run_id: 'attempt', suite: 'offline' },
	});

	expect(record.error).toMatch(/^review: /);
	expect(record).toMatchObject({
		model: 'team',
		passed: false,
		rounds: 4,
		cost_usd: 0.03,
		input_tokens: 300,
		steps: [
			{
				role: 'implement',
				model: 'script/implement',
				rounds: 2,
				cost_usd: 0.02,
			},
			{
				role: 'review',
				model: 'script/review',
				rounds: 2,
				cost_usd: 0.01,
			},
		],
	});
	expect(store.trace(record.session_id!).prompts).toMatchObject([
		{ ordinal: 0, runs: [{ requests: 2 }] },
		{ ordinal: 1, runs: [{ requests: 2 }] },
	]);
});
