/**
 * Classifier dispatch. Each classifier api in the catalog belongs to one
 * family here, and a model nobody claims comes back as a failed result rather
 * than as a thrown error the caller would have to unwrap.
 *
 * The families are loaded with this module, so `runtime.classify` keeps its
 * lazy `import('./classifier.ts')` and a host without classifier models never
 * pays for them.
 */
import { classify_decision } from './classifier/decision.ts';
import { classify_decisions } from './classifier/decisions.ts';
import type { ClassifierFamily } from './classifier/shared.ts';
import { unsupported } from './classifier/shared.ts';
import { classify_system_one } from './classifier/system-one.ts';
import type {
	ClassifierContext,
	ClassifierModel,
	ClassifierResult,
	SimpleStreamOptions,
} from './types.ts';

const families = new Map<string, ClassifierFamily>([
	['cloudflare-workers-ai-system-one', classify_system_one],
	['openai-decisions', classify_decisions],
	['pi-decision', classify_decision],
	['typesafe-system-one', classify_system_one],
]);

/** Every classifier api this package handles, for catalog coverage checks. */
export const classifier_apis: readonly string[] = [
	...families.keys(),
];

/** Classify `context` with `model`, whichever classifier api it names. */
export const classify: ClassifierFamily = (
	model: ClassifierModel,
	context: ClassifierContext,
	options?: SimpleStreamOptions,
): Promise<ClassifierResult> => {
	const family = families.get(model.api);

	if (!family) return Promise.resolve(unsupported(model));

	return family(model, context, options ?? {});
};
