import { isDeepStrictEqual } from 'node:util';
import { get_supported_thinking_levels } from '../src/helpers.ts';
import type { Model } from '../src/types.ts';
import type { Facts } from './models-dev.ts';

/** Compare native effort names. models.dev can express off as a separate toggle. */
export function effort_difference(
	model: Model,
	next: Pick<Facts, 'reasoning' | 'effort' | 'toggle'>,
) {
	if (!model.reasoning || !next.reasoning) return;

	const source = new Set(next.effort);
	const local = new Set<string>();

	if (next.toggle) source.add('none');

	for (const level of get_supported_thinking_levels(model)) {
		if (level === 'off') {
			// An omitted toggle isn't evidence that off is unsupported.
			if (next.toggle !== undefined || source.has('none'))
				local.add('none');
		} else if (next.effort) {
			local.add(model.thinkingLevelMap?.[level] ?? level);
		}
	}

	if (isDeepStrictEqual(local, source)) return;

	return { before: [...local].sort(), after: [...source].sort() };
}
