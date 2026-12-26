import type { Tool } from '@svarness/ai';
import type { JsonObject } from '@svarness/domain';

export function define_tool<Name extends string>(
	name: Name,
	description: string,
	properties: JsonObject,
	required: string[] = [],
): Tool & { name: Name } {
	return {
		name,
		description,
		parameters: {
			type: 'object',
			properties,
			required,
			additionalProperties: false,
		},
		constrainedSampling: { type: 'json_schema', strict: 'prefer' },
	};
}

export const path_field = {
	type: 'string',
	description:
		'Path relative to the workspace, absolute, or starting with ~/.',
};
