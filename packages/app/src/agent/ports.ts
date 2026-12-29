import type { ConversationOptions, MailPort } from '@svarness/core';
import {
	child_tools,
	type ChatModel,
	type WorkspaceTools,
} from '@svarness/domain';
import type {
	ChildConversation,
	ChildSpec,
	ConversationScope,
	LocalWorkspace,
	WorkspacePlace,
} from '@svarness/domain/harness-api';

export type ModelPlace =
	| WorkspacePlace
	| Pick<LocalWorkspace['ports'], 'root'>;

export type ChildPorts = NonNullable<
	Parameters<ConversationScope['create']>[2]
>;

export type ScopeOptions = Pick<
	ConversationScope,
	'checkout' | 'workspace_files' | 'cwd' | 'mail_history' | 'models'
> & {
	parent: ConversationOptions;
	ports?: ChildPorts;
	children?: (
		parent: string,
		find: (name: string) => ChildConversation | undefined,
	) => Pick<
		ScopeOptions,
		| 'model_for'
		| 'models'
		| 'mail_history'
		| 'on_turn_end'
		| 'session_of'
		| 'children'
	>;
	excluded?: readonly string[];
	current?: ConversationScope['current'];
	session_of?: ConversationScope['session_of'];
	model_for?: ModelFor;
	coordinator?: MailPort;
	on_turn_end?: (child: ChildConversation) => void;
};

export type ReadTools = Pick<
	WorkspaceTools,
	'read' | 'list' | 'codemode'
>;

export type ModelFor = (child: {
	name: string;
	model?: string;
	thinking?: string;
	tools?: ReadTools;
	place?: ModelPlace;
}) => ChatModel;

export function child_options(
	parent: ConversationOptions,
	choices: Omit<ChildSpec, 'task'>,
	model_for?: ModelFor,
	workspace?: ChildPorts,
): ConversationOptions {
	const unknown = (choices.tools ?? []).filter(
		(tool) => !child_tools.includes(tool),
	);

	if (unknown.length)
		throw new Error(`Unknown child tools: ${unknown.join(', ')}.`);
	const keep = new Set(choices.tools ?? child_tools);

	if (
		!model_for &&
		(choices.model !== undefined || choices.thinking !== undefined)
	)
		throw new Error(
			'This conversation cannot choose a model or thinking level.',
		);

	// Replacing a workspace must not restore tools absent from the parent.
	const ports = workspace ?? parent;

	return {
		...parent,
		model: model_for
			? model_for({
					name: choices.name,
					model: choices.model,
					thinking: choices.thinking,
					tools: workspace?.tools,
					place:
						workspace &&
						('place' in workspace
							? workspace.place
							: { root: workspace.root }),
				})
			: parent.model,
		writer:
			keep.has('write') && parent.writer ? ports.writer : undefined,
		shell:
			keep.has('shell') && parent.shell ? ports.shell : undefined,
		views:
			keep.has('views') && parent.views ? ports.views : undefined,
		recall: keep.has('recall') ? parent.recall : undefined,
		extra_tools:
			keep.has('extensions') && !workspace
				? () =>
						(parent.extra_tools?.() ?? []).filter(
							(tool) =>
								tool.inherit !== false &&
								choices.inherit_tool?.(tool.name) !== false,
						)
				: () => [],
		sources: [],
	};
}
