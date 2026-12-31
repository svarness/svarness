import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as v from 'valibot';
import { expect, test } from 'vite-plus/test';
import { eval_workspace } from '../test/repo.ts';
import {
	read_strategy,
	strategy_schema,
	strategy_variants,
	type Strategy,
} from './schema.ts';

const { scratch } = await eval_workspace();
const cheaper = 'provider/small';
const model = 'router/provider/large';

const plan = {
	role: 'plan',
	model,
	instructions: ' Inspect first.\n',
} as const;

const implement = {
	role: 'implement',
	model,
	thinking: 'xhigh',
} as const;

const review = {
	role: 'review',
	model: cheaper,
	tools: 'full',
	instructions: 'Check edits.',
} as const;

const rescue = { role: 'rescue', model, tools: 'edit' } as const;

const strategy: Strategy = {
	name: 'trial-1',
	skill: 'check-fix',
	steps: [plan, implement, review, rescue],
};

test('reads only strategy data, preserving instructions and omitted fields', async () => {
	const path = join(scratch, 'strategy.json');
	await writeFile(path, JSON.stringify(strategy));
	expect(await read_strategy(path)).toStrictEqual(strategy);

	await writeFile(path, JSON.stringify({ ...strategy, setup: [] }));
	await expect(read_strategy(path)).rejects.toThrow('strategy.json');

	await writeFile(path, '{');
	await expect(read_strategy(path)).rejects.toThrow('strategy.json');
});

test.each([
	{ name: '../outside' },
	{ name: 'two words' },
	{ skill: 'skills/example/SKILL.md' },
	{ skill: '' },
	{ steps: [] },
	{ steps: [plan, review] },
	{ steps: [implement, implement] },
	{ steps: [implement, review, review] },
	{ steps: [implement, plan] },
	{ steps: [review, implement] },
	{ steps: [implement, rescue, review] },
	{ steps: [implement, { role: 'other', model }] },
	{ steps: [{ ...implement, model: 'missing-provider' }] },
	{ steps: [{ ...implement, model: 'provider/' }] },
	{ steps: [{ ...implement, model: 'provider/two words' }] },
	{ steps: [{ ...implement, thinking: 'huge' }] },
	{ steps: [{ ...implement, instructions: ' \t\n' }] },
	{ steps: [{ ...implement, tools: 'read' }] },
	{ steps: [{ ...plan, tools: 'full' }, implement] },
	{ steps: [{ ...plan, tools: 'edit' }, implement] },
	{ steps: [{ ...implement, command: 'echo unexpected' }] },
])('rejects invalid strategy fields %j', (fields) => {
	expect(v.is(strategy_schema, { ...strategy, ...fields })).toBe(
		false,
	);
});

test('each label describes exactly one change to the original', () => {
	const original = structuredClone(strategy);
	const variants = strategy_variants(strategy, cheaper);
	expect(strategy).toStrictEqual(original);

	const { steps, skill } = strategy;

	const replace = (i: number, step: Strategy['steps'][number]) => ({
		skill,
		steps: steps.with(i, step),
	});

	const expected = {
		'no-plan': { skill, steps: [implement, review, rescue] },
		'no-review': { skill, steps: [plan, implement, rescue] },
		'no-rescue': { skill, steps: [plan, implement, review] },
		'no-skill': { steps },
		'no-plan-instructions': replace(0, { role: 'plan', model }),
		'cheaper-plan': replace(0, { ...plan, model: cheaper }),
		'no-implement-shell': replace(1, { ...implement, tools: 'edit' }),
		'cheaper-implement': replace(1, { ...implement, model: cheaper }),
		'no-review-instructions': replace(2, {
			role: 'review',
			model: cheaper,
			tools: 'full',
		}),
		'no-review-shell': replace(2, { ...review, tools: 'edit' }),
		'cheaper-rescue': replace(3, { ...rescue, model: cheaper }),
	};

	expect(variants).toStrictEqual(
		Object.entries(expected).map(([label, variant]) => ({
			...variant,
			name: `${strategy.name}-${label}`,
		})),
	);

	for (const variant of variants)
		expect(v.is(strategy_schema, variant)).toBe(true);
});

test('an edit-only implement step has no variants without a different model', () => {
	const minimal = v.parse(strategy_schema, {
		name: 'only',
		steps: [{ role: 'implement', model, tools: 'edit' }],
	});

	expect(strategy_variants(minimal)).toEqual([]);
	expect(strategy_variants(minimal, model)).toEqual([]);
	expect(() => strategy_variants(minimal, 'invalid')).toThrow(
		'provider/model',
	);
});
