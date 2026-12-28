import type { JsonObject, ReadOptions } from '@svarness/domain';

export function workspace_page(
	name: 'read' | 'list',
	args: JsonObject,
): ({ path: string } & ReadOptions) | undefined {
	let path = name === 'list' ? '.' : undefined;
	const page: ReadOptions = {};

	for (const [key, value] of Object.entries(args)) {
		if (key === 'path') {
			if (
				typeof value !== 'string' ||
				!value.trim() ||
				value.includes('\0')
			)
				return;
			path = value;
		} else {
			if (key !== 'limit' && !(name === 'read' && key === 'offset'))
				return;

			if (
				typeof value !== 'number' ||
				!Number.isSafeInteger(value) ||
				value < 1
			)
				return;
			page[key] = value;
		}
	}

	if (path) return { path, ...page };
}
