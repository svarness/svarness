import type {
	Evaluation,
	ExtensionJsonObject,
	ExtensionTool,
	HarnessApi,
} from 'svarness';
import * as v from 'valibot';
import { perform, type WorkflowSession } from './replay.ts';
import { replay_actions, type ReplayRequest } from './request.ts';

const positive = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const strings = v.pipe(v.array(v.string()), v.minLength(1));

function properties(pattern: string) {
	const named = (description: string) => ({
		type: 'string',
		pattern,
		description,
	});

	return {
		action: { type: 'string', enum: replay_actions },
		case_name: named(
			'One case. Required except for inspect. Choose a new name for capture.',
		),
		turn: {
			type: 'integer',
			minimum: 1,
			description:
				'Earlier user turn for inspect or capture. Default: latest eligible edit.',
		},
		check: {
			type: 'array',
			items: { type: 'string' },
			description:
				'Capture only: acceptance command as argv, not a shell string. Choose a check that fails before the fix.',
		},
		model_query: {
			type: 'string',
			description: 'Inspect: find configured models by ID or name.',
		},
		models: {
			type: 'array',
			items: { type: 'string' },
			description:
				'Provider/model IDs or current. Repeat for a comparison.',
		},
		strategy: named(
			'Name of a .svarness/strategies/<name>.json file, without extension.',
		),
		skill: named(
			'Apply a visible skill to plain models. For a team set it inside the strategy.',
		),
		attempts: {
			type: 'integer',
			minimum: 1,
			description: 'Attempts per setup; default 1.',
		},
		optimize: {
			type: 'boolean',
			description:
				'Requires strategy. Also try removing one step, skill, instruction or shell tool at a time.',
		},
		cheaper: {
			type: 'string',
			description:
				'Try this replacement provider/model for each role when optimizing.',
		},
		save_best: named(
			'Only if requested: export a clear winner as a new project skill.',
		),
		checkpoint: named(
			'Read the selected case from this saved checkpoint set instead.',
		),
		record_checkpoints: named(
			'Only if requested: new set for first failed tool rounds.',
		),
	} satisfies Record<keyof ReplayRequest, ExtensionJsonObject>;
}

export type WorkflowApi = Pick<HarnessApi, 'cwd'> & {
	session(signal: AbortSignal): WorkflowSession | undefined;
	helpers: Pick<HarnessApi['helpers'], 'error_text'>;
};

export function workflow_tool(
	api: WorkflowApi,
	engine: Evaluation,
): ExtensionTool {
	const model = v.pipe(
		v.string(),
		v.check((id) => id === 'current' || engine.valid_model(id)),
	);

	const identifier = v.pipe(
		v.string(),
		v.regex(new RegExp(engine.case_name_pattern)),
	);

	const input = v.strictObject({
		action: v.picklist(replay_actions),
		case_name: v.nullish(identifier),
		turn: v.nullish(positive),
		check: v.nullish(strings),
		model_query: v.nullish(v.string()),
		models: v.nullish(v.pipe(v.array(model), v.minLength(1))),
		strategy: v.nullish(identifier),
		skill: v.nullish(identifier),
		attempts: v.nullish(positive),
		optimize: v.nullish(v.boolean()),
		cheaper: v.nullish(model),
		save_best: v.nullish(identifier),
		checkpoint: v.nullish(identifier),
		record_checkpoints: v.nullish(identifier),
	} satisfies Record<keyof ReplayRequest, v.GenericSchema>);

	return {
		name: 'workflow',
		inherit: false,
		description:
			'Inspect session failures, earlier turns and project cases. Capture an earlier edit as a replay. Verify runs checks only. Preview compares plans without execution. Only run makes paid model calls; use it only when the user requests a run.',
		parameters: {
			type: 'object',
			properties: properties(engine.case_name_pattern),
			required: ['action'],
			additionalProperties: false,
		},
		check_command({ action }) {
			if (
				action !== 'inspect' &&
				action !== 'preview' &&
				action !== 'verify'
			)
				throw new Error(
					'Only inspect, preview and verify are available.',
				);
		},
		async run(args, signal) {
			signal.throwIfAborted();
			const session = api.session(signal);

			if (!session)
				return { is_error: true, text: 'No active session.' };

			try {
				const parsed = v.safeParse(input, structuredClone(args));

				if (!parsed.success)
					throw new Error(
						'Invalid workflow arguments: ' +
							parsed.issues
								.map((issue) => v.getDotPath(issue) ?? 'action')
								.join(', '),
					);
				const request = parsed.output;

				if (request.action !== 'inspect' && !request.case_name)
					throw new Error(
						'Choose one case_name. Use inspect to find saved cases.',
					);

				const text = await perform(
					{ session, workspace: api.cwd, engine },
					request,
					signal,
				);

				signal.throwIfAborted();

				return {
					text: session.redact(text),
					...(request.action === 'run' && {
						shown: session.redact(
							`Workflow trial: ${request.case_name} │ results in .svarness/eval-results/`,
						),
					}),
				};
			} catch (error) {
				signal.throwIfAborted();

				return {
					is_error: true,
					text: session.redact(api.helpers.error_text(error)),
				};
			}
		},
	};
}
