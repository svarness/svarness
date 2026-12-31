import type { ExtensionTool } from 'svarness';
import * as v from 'valibot';

export type McpExposure = 'direct' | 'codemode' | 'hidden';

const default_exposure: McpExposure = 'codemode';

const exposure_schema = v.picklist(['direct', 'codemode', 'hidden']);

export type Exposures = {
	exposure: McpExposure;
	tool_exposure: Readonly<Record<string, McpExposure>>;
};

export const exposure_fields = v.pipe(
	v.object({
		exposure: v.optional(exposure_schema, default_exposure),
		toolExposure: v.optional(
			v.record(v.string(), exposure_schema),
			{},
		),
	}),
	v.transform((fields): Exposures => ({
		exposure: fields.exposure,
		tool_exposure: fields.toolExposure,
	})),
);

const pattern = (key: string) =>
	new RegExp(
		`^${key
			.split('*')
			.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
			.join('.*')}$`,
	);

export function tool_exposure(
	{ exposure, tool_exposure }: Exposures,
	tool: string,
): McpExposure {
	const exact = tool_exposure[tool];

	if (exact) return exact;

	for (const [key, value] of Object.entries(tool_exposure))
		if (key.includes('*') && pattern(key).test(tool)) return value;

	return exposure;
}

export function exposed(
	tool: ExtensionTool,
	exposure: McpExposure,
	group?: { name: string; summary: string },
): ExtensionTool | undefined {
	if (exposure === 'hidden') return undefined;

	return exposure === 'direct'
		? { ...tool, codemode: 'also', ...(group && { group }) }
		: { ...tool, codemode: 'only', ...(group && { group }) };
}

export function widest(
	exposures: readonly McpExposure[],
): McpExposure {
	if (exposures.includes('direct')) return 'direct';

	return exposures.includes('codemode') ? 'codemode' : 'hidden';
}
