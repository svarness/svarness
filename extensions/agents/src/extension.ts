import { randomUUID } from 'node:crypto';
import type {
	ConversationScope,
	HarnessApi,
	WorkspaceManager,
} from 'svarness';
import { register_agent_ui } from './agent-ui.ts';
import { ask_merge } from './branch/review.ts';
import { checkout } from './checkout.ts';
import { delegation_feed } from './delegation-feed.ts';
import { child_tools, register_messaging } from './messaging.ts';
import { register_preferences } from './preferences.ts';
import { Team } from './team.ts';
import { tool_names } from './tools.ts';

function workspace_manager(
	value: unknown,
): value is WorkspaceManager {
	return (
		!!value &&
		typeof value === 'object' &&
		'providers' in value &&
		typeof value.providers === 'function' &&
		'text' in value &&
		typeof value.text === 'function' &&
		'open' in value &&
		typeof value.open === 'function'
	);
}

export default function register(api: HarnessApi) {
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

	function create(scope: ConversationScope) {
		const redact =
			api.session(lifetime.signal)?.redact ?? api.helpers.redact;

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
			const redact = ctx.session?.redact ?? api.helpers.redact;
			await ctx.ui.panel(
				delegation_feed(current, redact, signal),
				signal,
			);
		},
	});
	const refresh_picker = register_agent_ui(api, current);

	return current;
}
