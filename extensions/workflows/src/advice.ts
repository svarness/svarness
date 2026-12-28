import type { ExtensionCheckedTool, HarnessApi } from 'svarness';
import * as v from 'valibot';

export type WorkflowAdvice = Pick<
	HarnessApi['helpers'],
	'error_text'
> & {
	eval_advice?(case_name?: string): Promise<string>;
	model_history?(): string | undefined;
};

export type WorkflowSources = WorkflowAdvice & {
	readonly case_name_pattern: string;
};

async function advice_text(
	{ error_text }: WorkflowAdvice,
	label: string,
	read: () => string | Promise<string> | undefined,
) {
	try {
		return (await read()) ?? `${label} unavailable.`;
	} catch (error) {
		return `${label} unavailable: ${error_text(error)}`;
	}
}

export const project_text = (
	services: WorkflowAdvice,
	name?: string,
) =>
	advice_text(services, 'Project evals', () =>
		services.eval_advice?.(name),
	);

export async function recommendation(
	services: WorkflowAdvice,
	name?: string,
) {
	const project = await project_text(services, name);

	const history = await advice_text(
		services,
		'Workspace history',
		() => services.model_history?.(),
	);

	return [project, history];
}

export function workflow_advice(
	services: WorkflowSources,
	for_call?: (signal: AbortSignal) => WorkflowAdvice,
) {
	// An empty case_name or null means no case, as before.
	const parameters = {
		type: 'object',
		additionalProperties: false,
		properties: {
			case_name: {
				type: ['string', 'null'],
				pattern: `^$|${services.case_name_pattern}`,
				description:
					'Exact case ID from a prior result, not a skill or topic. Omit if unknown.',
			},
		},
	} as const;

	const tool: ExtensionCheckedTool<typeof parameters> = {
		name: 'workflow_advice',
		description:
			'Read measured project comparisons and separate workspace history. Start with no arguments to see the latest results and available case IDs. Prefer matching evals over general history. Never runs a benchmark.',
		parameters,
		checked: true,
		async run(args, signal) {
			signal.throwIfAborted();

			const text = await recommendation(
				for_call?.(signal) ?? services,
				v.is(v.string(), args.case_name) && args.case_name
					? args.case_name
					: undefined,
			);

			signal.throwIfAborted();

			return { text: text.join('\n\n') };
		},
	};

	return tool;
}
