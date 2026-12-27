import { catalog_data, type GatewayDetails } from './catalog-data.ts';
import type { ClassifierModel, Model, Provider } from './types.ts';

export type CatalogEntry = {
	provider: Provider;
	classifiers: ClassifierModel[];
	env_keys: string[];
};

// The public model describes one endpoint, not the gateway's upstream routes.
function model_info<T extends Model | ClassifierModel>(
	entry: T & GatewayDetails,
): T {
	const model = structuredClone(entry);
	delete model.enabled;
	delete model.free;
	delete model.lab;
	delete model.providers;

	return model;
}

/** A runtime may customize its models without mutating the shared snapshot. */
export function catalog(): CatalogEntry[] {
	return catalog_data.map(({ provider, classifiers, env_keys }) => {
		const { models, ...info } = provider;
		const chat = models.map(model_info);

		return {
			provider: {
				...structuredClone(info),
				getModels: () => chat.slice(),
			},
			classifiers: classifiers.map(model_info),
			env_keys: [...env_keys],
		};
	});
}
