import type { ProviderEntry } from '../../contracts.ts';
import type { DaytonaFetch } from './api.ts';

export const daytona_id = 'daytona';

export const daytona = (
	patient_fetch?: DaytonaFetch,
): ProviderEntry => ({
	id: daytona_id,
	label: 'Daytona',
	needs: 'A Daytona API key; usage is billed by Daytona per second.',
	key: { format: 'API key from the Daytona dashboard' },
	image: 'image',
	image_required: false,
	networks: ['open', 'none', 'allow'],
	check_sites: () => undefined,
	sizes: false,
	load: async () => {
		const { create_daytona_provider } = await import('./index.ts');

		return (options) =>
			create_daytona_provider(options, patient_fetch);
	},
});
