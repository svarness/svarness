import { thinking_values } from '@svarness/domain';
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import * as v from 'valibot';
import type { EvalCase } from './cases.ts';
import type { live_sources } from './live.ts';
import { observed_pick, type ModelSummary } from './results.ts';
import type { ModelSource } from './run.ts';
import { read_eval_skill } from './skill.ts';
import { adopt_strategy } from './strategy/adopt.ts';
import {
	read_strategy,
	strategy_variants,
	type Strategy,
} from './strategy/schema.ts';

export type ExperimentOptions = {
	model?: string[];
	strategy?: string[];
	optimize?: boolean;
	cheaper?: string;
	thinking?: string;
	skill?: string;
};

const hash_bytes = (data: Buffer | string) =>
	createHash('sha256').update(data).digest('hex');

async function hash_directory(
	root: string,
	prefix = '',
): Promise<[string, string][]> {
	if (!(await stat(root).catch(() => undefined))?.isDirectory())
		return [];

	const entries = (await readdir(root, { withFileTypes: true })).sort(
		(a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
	);

	const files: [string, string][] = [];

	for (const entry of entries) {
		const path = join(root, entry.name);
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;

		if (entry.isDirectory())
			files.push(...(await hash_directory(path, rel)));
		else if (entry.isFile())
			files.push([rel, hash_bytes(await readFile(path))]);
	}

	return files;
}

/**
 * Hashes case definitions together with each case's `fixture/`, `checks/`,
 * and base `patch` contents. Oracle files (`solution.patch`, `solution.reply.txt`)
 * are intentionally excluded so adding or updating an oracle does not invalidate
 * saved model results.
 */
export async function suite_hash(cases: readonly EvalCase[]) {
	const entries = await Promise.all(
		cases.map(
			async ({ name, dir, prompt, setup, checks, start }) => ({
				name,
				prompt,
				setup,
				checks,
				commit: start.kind === 'base' ? start.commit : undefined,
				...(start.kind === 'base' &&
					start.patch && {
						patch: hash_bytes(await readFile(start.patch)),
					}),
				...(start.kind === 'fixture' && {
					fixture: await hash_directory(start.dir),
				}),
				check_files: await hash_directory(join(dir, 'checks')),
			}),
		),
	);

	return hash_bytes(JSON.stringify(entries));
}

export async function experiment_plan(
	start: string,
	workspace: string,
	values: ExperimentOptions,
) {
	const models = values.model ?? [];
	const strategies: Strategy[] = [];

	const skills = new Map<
		string,
		Awaited<ReturnType<typeof read_eval_skill>>
	>();

	for (const file of values.strategy ?? []) {
		const strategy = await read_strategy(resolve(start, file));
		strategies.push(strategy);

		if (values.optimize)
			strategies.push(...strategy_variants(strategy, values.cheaper));

		if (strategy.skill && !skills.has(strategy.skill))
			skills.set(
				strategy.skill,
				await read_eval_skill(workspace, strategy.skill),
			);
	}

	const labels = [...models, ...strategies.map((s) => s.name)];

	if (new Set(labels).size !== labels.length)
		throw new Error('Give each model and strategy a different name.');

	const fingerprints = strategies.map((s) => ({
		name: s.name,
		sha256: hash_bytes(
			JSON.stringify([
				s,
				s.skill && skills.get(s.skill)?.skill.sha256,
			]),
		),
		...(s.skill && { skill: skills.get(s.skill)?.skill }),
	}));

	return {
		models,
		strategies,
		skills,
		labels,
		fingerprints,
		thinking: values.thinking,
	};
}

type TrialPlan = Awaited<ReturnType<typeof experiment_plan>>;

export async function save_choice(
	workspace: string,
	name: string,
	plan: TrialPlan,
	summaries: ModelSummary[],
	skill?: string,
) {
	const { choice } = observed_pick(summaries);

	if (!choice) return 'No clear winner. No skill saved.';

	const selected: Strategy = plan.strategies.find(
		(s) => s.name === choice.model,
	) ?? {
		name,
		skill,
		steps: [{ role: 'implement', model: choice.model }],
	};

	const thinking = v.parse(
		v.picklist(thinking_values),
		plan.thinking ?? 'off',
	);

	const steps = selected.steps.map((step) => ({
		...step,
		thinking: step.thinking ?? thinking,
	}));

	const path = await adopt_strategy(
		workspace,
		{ ...selected, steps },
		name,
	);

	return `Saved ${choice.model} as ${path}. Ask to use ${name}.`;
}

export function preview_plan(plan: TrialPlan, trials: number) {
	const roles = plan.strategies.reduce(
		(sum, s) => sum + s.steps.length,
		plan.models.length,
	);

	const attempts = trials * plan.labels.length;
	const turns = roles * trials;

	return [
		`${attempts} attempt${attempts === 1 ? '' : 's'}, at most ${turns} agent turn${turns === 1 ? '' : 's'} (each can make multiple requests)`,
		...plan.models,
		...plan.strategies.map(
			(s) =>
				`${s.name}${s.skill ? ` [${s.skill}]` : ''}: ${s.steps.map((step) => `${step.role} ${step.model}`).join(' → ')}`,
		),
	].join('\n');
}

export async function experiment_sources(
	plan: TrialPlan,
	load: typeof live_sources,
) {
	const sources: ModelSource[] = plan.models.length
		? await load(plan.models, plan.thinking)
		: [];

	const known = new Map(
		sources.map((source) => [
			JSON.stringify([source.name, plan.thinking]),
			source,
		]),
	);

	for (const strategy of plan.strategies) {
		const steps: NonNullable<ModelSource['strategy']> = [];

		for (const step of strategy.steps) {
			const thinking = step.thinking ?? plan.thinking;
			const key = JSON.stringify([step.model, thinking]);

			const source =
				known.get(key) ?? (await load([step.model], thinking))[0];

			if (!source)
				throw new Error(`Could not resolve ${step.model}.`);
			known.set(key, source);
			const skill = step.role === 'implement' && strategy.skill;
			steps.push({
				...step,
				source,
				...(skill && { apply_skill: plan.skills.get(skill)?.apply }),
			});
		}

		sources.push({
			name: strategy.name,
			strategy: steps,
			create: (tools) => steps[0].source.create(tools),
		});
	}

	return sources;
}
