import type { Inventory } from '#lib/server/inventories.ts';
import type { PageServerLoad } from './$types';

export const load = (async ({ fetch }) => {
	const response = await fetch('/api/inventories');
	const reports: Inventory[] = await response.json();

	return { reports };
}) satisfies PageServerLoad;
