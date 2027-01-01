import type {
	ModelPlace,
	ReadTools,
} from '@svarness/app/agent/ports';
import type { AgentRecording } from '@svarness/app/agent/sessions';
import type { LiveLaunch } from '@svarness/app/args';
import { capabilities_summary } from '@svarness/app/commands/commands';
import { Questions } from '@svarness/app/questions';
import { session_classifier } from '@svarness/app/session/classifier';
import type { bind_session_services } from '@svarness/app/session/services.svelte';
import { image_policy } from '@svarness/app/settings/fields';
import type { Settings } from '@svarness/app/settings/settings.svelte';
import { caching_of } from '@svarness/app/settings/turn-settings';
import { ProjectTrust } from '@svarness/app/trust';
import {
	Conversation,
	QueuedMail,
	type ConversationOptions,
} from '@svarness/core';
import type { WorkspaceTools } from '@svarness/domain';
import type { ModelAccess, Selection } from '@svarness/model';
import { observe_model } from '@svarness/store';
import {
	session_commands,
	start_extensions,
} from './extensions/index.ts';
import { review_tool } from './transcript/diff-review.ts';

type LaunchFlags = Pick<
	LiveLaunch,
	'approve' | 'extensions' | 'print'
>;

function start_session(
	live: typeof import('@svarness/model'),
	cwd: string,
	settings: Settings,
	access: ModelAccess,
	session: AgentRecording['session'],
	flags?: LaunchFlags,
) {
	const questions = new Questions();

	const trust = new ProjectTrust({
		cwd,
		questions,
		override: flags?.approve,
		store: live.open_trust_store(access.auth_path),
		setting: () => settings.project_trust,
	});

	const extensions = start_extensions({
		auth_path: access.auth_path,
		cwd,
		session,
		questions,
		trust,
		extensions: settings.extensions,
		extension_files: flags?.extensions,
		interactive: !flags?.print,
		add_themes: (registered) => settings.add_themes(registered),
	});

	if (!flags?.print) {
		void extensions.user.found.register(
			(api) =>
				api.register_tool(
					review_tool(api, () => extensions.user.host?.review),
				),
			'open_diff_review',
		);
	}

	const agent = live.create_agent_source(
		cwd,
		() => settings.project_context === 'on',
		undefined,
		() => extensions.user.info(),
	);

	return { extensions, trust, agent };
}

export function open_live_model(
	live: typeof import('@svarness/model'),
	cwd: string,
	tools: WorkspaceTools,
	settings: Settings,
	access: ModelAccess,
	flags?: LaunchFlags,
) {
	let owner:
		| { chat: Conversation; session: AgentRecording['session'] }
		| undefined;
	const session = () => owner?.session();

	const { extensions, trust, agent } = start_session(
		live,
		cwd,
		settings,
		access,
		session,
		flags,
	);

	const registry = extensions.user;

	const open = (
		selection: () => Selection,
		suggesting: () => boolean,
		own: ReadTools = tools,
		cache_key = session,
		place?: ModelPlace,
	) =>
		live.create_live_model(
			{ ...own, images: () => image_policy(settings) },
			selection,
			Promise.resolve(access),
			() => capabilities_summary(session_commands(extensions)),
			place && 'repo' in place
				? () => live.workspace_context(agent.context(), place).context
				: () => agent.context(place?.root),
			{
				env_override: false,
				suggesting,
				classifier(signal, on_request) {
					if (!owner) return;
					return session_classifier(
						{ access, settings, chat: owner.chat },
						cache_key(),
						signal,
						on_request,
					);
				},
				caching: () => caching_of(settings.prompt_cache, cache_key()),
				requests: settings.requests,
				context_window: settings.windows.for_model,
			},
		);

	return {
		model: open(
			() => settings.session_model.effective(),
			() => !flags?.print && settings.suggest === 'on',
		),
		agent,
		extensions,
		trust,
		bind(
			chat: Conversation,
			parent: ConversationOptions,
			record: AgentRecording,
		) {
			owner = { chat, session: record.session };
			registry.command_host = {
				session,
				access,
				chat,
				settings,
				cwd,
				trust,
				log: record.stores.observability,
				tools: (name) => registry.found.read_tools(name),
				hooks: parent.hooks,
				run_call: live.run_call,
			};

			registry.found.create_inbox = <T>() => new QueuedMail<T>(chat);
			registry.found.start_conversations = (
				scopes,
				excluded,
				owner,
			) => {
				scopes.start(
					{ ...record, owner },
					{
						open,
						settings,
						access,
						parent,
						coordinator: chat,
						excluded,
						workspace_files: (place) =>
							live.workspace_context(agent.context(), place).copies,
					},
				);
			};
		},
	};
}

export function bind_live_services(
	{
		services,
		on_saved,
		session_start,
	}: ReturnType<typeof bind_session_services>,
	opened: ReturnType<typeof open_live_model>,
) {
	const registry = opened.extensions.user;
	registry.found.session = session_start;
	registry.session_signal = () =>
		services.session_signal?.() ?? registry.found.signal;

	on_saved(() => registry.found.saved());
	services.agent_info = opened.agent.info;
	services.trust = opened.trust;
	const usage = services.usage.bind(services);

	if (registry.command_host) {
		registry.command_host.services = services;
		registry.command_host.trace = services.trace?.bind(services);
		registry.command_host.usage = () =>
			usage('session', 'totals').totals;
	}

	services.usage = (...args) => {
		const summary = usage(...args);

		// Extension details are keyed by name, not saved session ID.
		for (const matches of Map.groupBy(
			summary.agents ?? [],
			(row) => row.name,
		).values()) {
			if (matches.length !== 1) continue;
			const [row] = matches;
			const detail = registry.found.usage_detail(row.name);

			if (detail) row.detail = detail;
		}

		return summary;
	};
}

export function open_conversation(
	opened: ReturnType<typeof open_live_model> | undefined,
	options: ConversationOptions,
	record: AgentRecording,
) {
	const parent = {
		...options,
		model: observe_model(options.model, record.stores, {
			workspace: record.workspace,
			session: record.session,
			messages: () => chat.messages,
		}),
	};

	const chat: Conversation = new Conversation(parent);
	opened?.bind(chat, parent, record);

	return chat;
}
