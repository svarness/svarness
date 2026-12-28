import type { PlanChange } from '../types.ts';
import type { PlanItem } from './index.ts';

export function goal_change(
	items: Map<string, PlanItem>,
): PlanChange {
	const goal = items.values().find((item) => item.kind === 'goal');

	return { kind: 'goal', item: goal?.id, depends: [] };
}

export function question_change(owner: string): PlanChange {
	return { kind: 'question', owner, depends: [] };
}

export function can_decide(item: PlanItem) {
	return item.kind === 'question' || item.kind === 'decision';
}

export function decision_change(previous?: PlanItem): PlanChange {
	if (!previous || !can_decide(previous))
		throw new Error('Choose a question or decision in this room.');

	return {
		kind: 'decision',
		item: previous.id,
		owner: previous.owner,
		depends: [],
	};
}
