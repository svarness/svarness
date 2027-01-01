import type { ChatModel, WorkspaceTools } from '@svarness/domain';
import {
	open_model_access,
	type ModelAccess,
	type Selection,
} from './access/index.ts';
import { attachment_options } from './attachment.ts';
import { compaction_plan } from './compaction.ts';
import type { AgentContext } from './context/agent/context.ts';
import {
	with_resized_images,
	type ResizeCache,
} from './images/index.ts';
import {
	bind_model,
	consume_stream,
	type ModelCapabilities,
} from './protocol.ts';
import { request_reasoning_summary } from './reasoning-summary.ts';
import {
	with_request_settings,
	type Caching,
	type RequestSettings,
} from './request/options.ts';
import { side_methods } from './side-request.ts';

export {
	node_fetch,
	proxied_fetch,
	type NodeFetchOptions,
} from './http.ts';

export { image_tokens, text_tokens } from './token-estimates.ts';

export function split_model_id(id: string) {
	const at = id.indexOf('/');

	if (at < 0) return;

	return { provider: id.slice(0, at), model: id.slice(at + 1) };
}

export function parse_model_id(id: string) {
	if (/\s/.test(id)) return;
	const selection = split_model_id(id);

	if (selection?.provider && selection.model) return selection;
}

export function env_selection(value = process.env.SVARNESS_MODEL) {
	return value === undefined
		? undefined
		: parse_model_id(value.trim());
}

export function effective_selection<T extends Selection>(
	selection: T,
	override?: ReturnType<typeof env_selection>,
) {
	return { ...selection, ...override };
}

type LiveModelSettings = {
	env_override?: boolean;
	suggesting?: () => boolean;
	classifier?: ChatModel['classifier'];
	caching?: () => Caching;
	requests?: () => RequestSettings;
	context_window?: (
		provider: string,
		model: string,
	) => number | undefined;
};

function create_live_model(
	tools?: WorkspaceTools,
	selection?: () => Selection,
	access?: Promise<ModelAccess>,
	capabilities?: ModelCapabilities,
	agent?: () => AgentContext,
	read?: LiveModelSettings,
): ChatModel {
	const { suggesting } = read ?? {};

	let opened = access;

	const models_now = async () => {
		opened ??= open_model_access();

		return opened;
	};

	const active = () =>
		effective_selection(
			selection?.() ?? {},
			read?.env_override === false ? undefined : env_selection(),
		);

	const resolve = async (attachment = false) => {
		const models = with_request_settings(
			await models_now(),
			attachment ? { requests: read?.requests } : (read ?? {}),
		);

		const { model, reasoning } = await models.resolve(active());

		const window = read?.context_window?.(model.provider, model.id);

		const chosen = window
			? { ...model, contextWindow: window }
			: model;

		return { models, chosen, reasoning };
	};

	const resized_images: ResizeCache = new Map();

	const model = bind_model(
		async (
			context,
			signal,
			on_text,
			on_thinking,
			attachment,
			on_thinking_end,
		) => {
			const { models, chosen, reasoning } =
				await resolve(!!attachment);

			signal.throwIfAborted();

			const built = context(chosen);

			const events = models.stream(
				chosen,
				tools?.images?.().resize
					? await with_resized_images(built, resized_images)
					: built,
				{
					signal,
					toolChoice: 'auto',
					reasoning,
					onPayload: (payload) => request_reasoning_summary(payload),
					...(attachment &&
						attachment_options(chosen, attachment, active)),
				},
			);

			const message = await consume_stream(
				events,
				signal,
				on_text,
				on_thinking,
				on_thinking_end,
			);

			return {
				...message,
				context_window: chosen.contextWindow,
				max_output: Math.min(
					read?.requests?.().max_tokens ?? Infinity,
					chosen.maxTokens,
				),
			};
		},
		tools,
		capabilities,
		undefined,
		agent,
	);

	return {
		reply: (input) => model.reply(input),
		classifier: read?.classifier,
		breakdown: (messages) => model.breakdown?.(messages),
		plan_compaction: compaction_plan,
		...side_methods(resolve, suggesting),
	};
}

export { create_live_model };

export { nearest_thinking_level } from '@svarness/ai';

export { fast_mode } from './request/speed.ts';

export type { Caching, RequestSettings } from './request/options.ts';

export {
	default_role,
	read_role,
	role_path,
	save_role,
} from './role-file.ts';

export {
	login_methods,
	open_model_access,
	type CredentialSource,
	type LoginMethod,
	type ModelAccess,
	type ModelInfo,
	type ProviderInfo,
	type Selection,
} from './access/index.ts';

export {
	AuthFileError,
	default_auth_path,
	stored_secrets,
} from './access/auth-file.ts';

export {
	restore_tool_rounds,
	stored_tool_rounds,
} from './tool-rounds.ts';

export { workspace_context } from './context/workspace-context.ts';

export {
	agent_info,
	create_agent_source,
	load_agent_context,
	type AgentContext,
} from './context/agent/context.ts';

export {
	bind_model,
	ConfigurationError,
	type ModelReply,
	type Request,
} from './protocol.ts';

export { skill_prompt } from './prompt/skill.ts';

export type { ExtensionsInfo } from './prompt/extensions.ts';

export { built_in_tool_names, run_call } from './tools/dispatch.ts';

export { task_tool_names } from './tools/task.ts';

export { lookup_docs } from './tools/docs.ts';

export { checked_tool } from './tools/checked.ts';

export { mask, redact } from './secrets.ts';

export type {
	AuthEvent,
	AuthInteraction,
	AuthPrompt,
	AuthType,
} from '@svarness/ai';

export {
	decide_trust,
	open_trust_store,
	type SavedTrust,
	type TrustDecision,
	type TrustInput,
	type TrustStore,
} from './trust.ts';
