import { discover_inventories } from '#lib/server/inventories.ts';
import type { RequestHandler } from './$types';

export const prerender = true;

export const GET: RequestHandler = async () => {
	try {
		return Response.json(await discover_inventories());
	} catch (error) {
		console.warn('Could not build the release inventory:', error);

		return Response.json([]);
	}
};
