import { QueuedMail } from '@svarness/core';
import type {
	ChildConversation,
	ConversationScope,
} from '@svarness/domain/harness-api';
import { checked_tool } from '@svarness/model';
import { Child, agent_chat } from './agent.svelte.ts';
import {
	child_options,
	type ChildPorts,
	type ScopeOptions,
} from './ports.ts';

function nested_scope(
	options: ScopeOptions,
	child: ChildConversation,
	parent: ScopeOptions['parent'],
	ports?: ChildPorts,
) {
	const nested: ConversationScope = conversation_scope({
		...options,
		parent,
		ports,
		coordinator: agent_chat(child),
		current: () => child.accepts_messages,
		mail_history: undefined,
		session_of: undefined,
		on_turn_end: undefined,
		...options.children?.(child.name, (name) =>
			nested.children.find((item) => item.name === name),
		),
		// Nested local operations belong to the new checkout, never the old one.
		...(ports && {
			cwd: 'place' in ports ? ports.place.root : ports.root,
			workspace_files: undefined,
			checkout: 'place' in ports ? undefined : options.checkout,
		}),
	});

	return nested;
}

const disposed = new WeakSet<ConversationScope>();

export async function dispose_scope(scope: ConversationScope) {
	disposed.add(scope);
	scope.queue.interrupt();

	for (const child of scope.children) child.dispose();
	await Promise.all(scope.children.map((child) => child.closed));
}

export function conversation_scope(
	options: ScopeOptions,
): ConversationScope {
	let children = $state.raw<ChildConversation[]>([]);

	const current = (): boolean =>
		!disposed.has(scope) && (options.current?.() ?? true);

	const scope: ConversationScope = {
		get children() {
			return children;
		},
		cwd: options.cwd ?? options.parent.shell?.cwd,
		queue: new QueuedMail(options.coordinator, current),
		mail_history: options.mail_history,
		models: options.models,
		current,
		session_of: options.session_of ?? (() => undefined),
		checkout: options.checkout,
		workspace_files: options.workspace_files,
		create(spec, tools = [], ports = options.ports, bind) {
			if (disposed.has(scope))
				throw new Error('Conversation scope closed.');

			const setup = child_options(
				options.parent,
				spec,
				options.model_for,
				ports,
			);

			const own = tools.map(checked_tool);

			const extra_tools = () => [
				...(setup.extra_tools?.() ?? []).filter(
					(tool) => !options.excluded?.includes(tool.name),
				),
				...own,
			];

			const child = new Child(
				spec,
				{ ...setup, extra_tools },
				options.on_turn_end,
			);

			if (bind) {
				const nested = nested_scope(options, child, setup, ports);
				const binding = bind(nested);
				own.push(...binding.tools.map(checked_tool));
				child.bind_children(async () => {
					try {
						await binding.dispose();
					} finally {
						await dispose_scope(nested);
					}
				});
			}

			children = [...children, child];

			return child;
		},
	};

	return scope;
}
