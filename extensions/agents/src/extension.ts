import { randomUUID } from 'node:crypto';
import type {
	ConversationScope,
	ExtensionContext,
	ExtensionSession,
	HarnessApi,
	WorkspaceManager,
} from 'svarness';
import * as v from 'valibot';
import {
	register_agent_ui,
	type AgentUi,
	type AgentUiApi,
	type PickerCommand,
} from './agent-ui.ts';
import { ask_merge } from './branch/review.ts';
import { checkout } from './checkout.ts';
import { delegation_feed } from './delegation-feed.ts';
import type { GitHelpers } from './git.ts';
import {
	child_tools,
	register_messaging,
	type MessagingApi,
} from './messaging.ts';
import {
	register_preferences,
	type PreferenceApi,
} from './preferences.ts';
import { Team } from './team.ts';
import { tool_names } from './tools.ts';

const workspace = v.object({
	providers: v.function(),
	text: v.function(),
	open: v.function(),
});

function workspace_manager(
	value: unknown,
): value is WorkspaceManager {
	return v.is(workspace, value);
}

export type TreeCommand = {
	name: 'agent-tree';
	description: string;
	run(
		args: string,
		ctx: {
			signal: AbortSignal;
			session?: Pick<ExtensionSession, 'redact'>;
			ui: Pick<ExtensionContext['ui'], 'panel'>;
		},
	): Promise<void>;
};

type AgentApi = Omit<AgentUiApi, 'ui' | 'register_command'> &
	MessagingApi &
	PreferenceApi &
	Pick<HarnessApi, 'events' | 'register_tool_source'> & {
		helpers: GitHelpers & Pick<HarnessApi['helpers'], 'redact'>;
		ui(
			signal: AbortSignal,
		): AgentUi & Pick<ExtensionContext['ui'], 'select'>;
		register_command(command: PickerCommand | TreeCommand): void;
	};

export default function register(api: AgentApi) {
	const roots = new Map<ConversationScope, Team>();
	const lifetime = new AbortController();
	const preferences = register_preferences(api);
	let session: AbortSignal | undefined;
	let active: Team | undefined;

	function current() {
		if (lifetime.signal.aborted) return;
		const scope = api.conversations();

		if (!scope) return;
		active = roots.get(scope) ?? create(scope);

		return active;
	}

	function redactor(handle?: Pick<ExtensionSession, 'redact'>) {
		return (
			handle?.redact?.bind(handle) ??
			api.helpers.redact.bind(api.helpers)
		);
	}

	function create(scope: ConversationScope) {
		const redact = redactor(api.session(lifetime.signal));

		const team = new Team(scope, {
			preferences,
			child_tools: (identity) =>
				child_tools(api, () =>
					scope.current() ? identity() : undefined,
				),
			checkout: (scope) => checkout(scope, api.helpers, redact),
			workspace: () =>
				api.provided('workspace').find(workspace_manager),
			invalidate: () => {
				if (lifetime.signal.aborted || !scope.current()) return;
				api.invalidate();
				refresh_picker();
			},
			async prompt(branch, closed) {
				const signal = AbortSignal.any([
					closed,
					lifetime.signal,
					...(session ? [session] : []),
				]);

				if (signal.aborted || !scope.current()) return false;
				const merge = await ask_merge(api.ui(signal), branch);

				return merge && !signal.aborted;
			},
		});

		roots.set(scope, team);
		team.on_dispose = () => roots.delete(scope);
		team.activity = (ref) => {
			const owner = session;
			const run = randomUUID();
			let started = false;

			return (state) => {
				if (
					!owner ||
					owner.aborted ||
					lifetime.signal.aborted ||
					!scope.current()
				)
					return;

				if (state === 'started') started = true;

				if (started)
					api.events.emit('agents:activity', { ref, run, state });
			};
		};

		team.delegate = (agent, to) => {
			const inbox = peers();

			if (!inbox || !scope.current())
				throw new Error('No active session for peer messaging.');

			return inbox.delegate(agent, to);
		};

		return team;
	}

	api.on('session_start', ({ signal }) => {
		session = signal;
	});
	api.on('session_end', () => {
		active?.detach();
		active = undefined;
		session = undefined;
	});
	api.on('user_sent', () => current()?.user_sent());
	api.on('dispose', async () => {
		lifetime.abort();
		active = undefined;
		await Promise.all(
			Array.from(roots.values(), (team) => team.dispose()),
		);
	});

	const peers = register_messaging(api, current);
	api.register_tool_source(tool_names, () =>
		lifetime.signal.aborted
			? []
			: [...(current()?.tools() ?? []), ...(peers()?.tools() ?? [])],
	);
	api.register_command({
		name: 'agent-tree',
		description: 'Follow this team’s agents, workers and their tasks',
		async run(_args, ctx) {
			const signal = AbortSignal.any([ctx.signal, lifetime.signal]);
			const redact = redactor(ctx.session);
			await ctx.ui.panel(
				delegation_feed(current, redact, signal),
				signal,
			);
		},
	});
	const refresh_picker = register_agent_ui(api, current);

	return current;
}
