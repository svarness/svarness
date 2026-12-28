import { thinking_values } from '@svarness/domain';

export type ModelCatalog = {
	provider_name(id: string): string;
	model(
		provider: string,
		id: string,
	):
		| {
				thinking: readonly (typeof thinking_values)[number][];
				context_window?: number;
		  }
		| undefined;
};

export const thinking_levels = thinking_values.map((value) => ({
	value,
	label:
		value === 'xhigh'
			? 'Extra high'
			: value.charAt(0).toUpperCase() + value.slice(1),
}));
