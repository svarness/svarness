import {
	observability_ranges,
	type AgentInfo,
	type PickerOption,
} from '@svarness/domain';
import type { ExtensionSlashCommand } from '@svarness/domain/harness-api';
import { built_in_tool_names } from '@svarness/model';
import type { NoticeContent } from '@svarness/presentation';
import { skill_prefix } from './skill-command.ts';

export const message = (text: NoticeContent) =>
	({ kind: 'message', text }) as const;

export type Choice = PickerOption & {
	prompt_hint?: string;
	changes?: boolean;
	takes_args?: boolean;
};

type ArgumentCompleter = NonNullable<
	ExtensionSlashCommand['get_argument_completions']
>;

export function argument_choices(options: readonly Choice[]) {
	return ((prefix) =>
		options.filter(
			({ id }) => id.startsWith(prefix) && id !== prefix,
		)) satisfies ArgumentCompleter;
}

export function listed_command({
	name,
	description,
	changes,
	takes_args,
	prompt_hint,
}: Omit<ExtensionSlashCommand, 'run'> &
	Pick<Choice, 'prompt_hint'>): Choice {
	return {
		id: name,
		label: `/${name}`,
		description,
		prompt_hint,
		changes,
		takes_args,
	};
}

export const observability_options = [
	'tui',
	'trace',
	...observability_ranges,
] as const;

export const commands: readonly Choice[] = [
	listed_command({
		name: 'help',
		description: 'Browse commands',
	}),
	listed_command({
		name: 'settings',
		description: 'Theme, provider, model, approvals… (F2)',
	}),
	listed_command({
		name: 'theme',
		description: 'Choose a color theme',
	}),
	listed_command({
		name: 'suggest',
		description:
			'Next-prompt suggestion: on, off, or empty to show it',
	}),
	listed_command({
		name: 'tools',
		description: 'Show workspace tools and limits',
	}),
	listed_command({
		name: 'tasks',
		description:
			'Manage shell tasks; start or wake followed by a command',
	}),
	listed_command({
		name: 'history',
		prompt_hint: '(resume chat/agent)',
		description: 'Resume a workspace session or an ended agent',
		changes: true,
	}),
	listed_command({
		name: 'resume',
		description: 'Open the same session picker as /history',
		changes: true,
	}),
	listed_command({
		name: 'new',
		prompt_hint: '(empty chat)',
		description: 'Start a fresh workspace session',
		changes: true,
	}),
	listed_command({
		name: 'fork',
		prompt_hint: 'title (copy chat, shared files)',
		description:
			'Copy this chat and switch to it. Optional: /fork name',
		changes: true,
	}),
	listed_command({
		name: 'session',
		prompt_hint: '(ID/name/workspace)',
		description: 'Show this session’s ID, name and workspace',
	}),
	listed_command({
		name: 'name',
		prompt_hint: 'title',
		takes_args: true,
		description: 'Name this session; empty shows the current name',
	}),
	listed_command({
		name: 'reload',
		description:
			'Build the app again in place, reopening this session',
		changes: true,
	}),
	listed_command({
		name: 'undo',
		prompt_hint: '(last edits)',
		description: "Revert the last turn's file changes (^Z)",
		changes: true,
	}),
	listed_command({
		name: 'rewind',
		prompt_hint: '(go back or branch)',
		description: 'Go back to an earlier turn, or branch (Esc Esc)',
		changes: true,
	}),
	listed_command({
		name: 'compact',
		prompt_hint: 'focus (summarise)',
		description:
			'Summarise older turns to free context; text after it is the focus',
		changes: true,
	}),
	listed_command({
		name: 'usage',
		description: 'Show model and tool usage',
	}),
	listed_command({
		name: 'observability',
		prompt_hint: `${observability_options.join('|')} (dashboard/trace/report)`,
		description: `Open the dashboard in your browser; tui for terminal trace; ${observability_ranges.join(', ')} for reports`,
	}),
	listed_command({
		name: 'storage',
		prompt_hint: 'compact (shrink database)',
		description:
			'Show the database file, its size and row counts; compact shrinks it',
	}),
	listed_command({
		name: 'skills',
		description:
			'Browse reusable workflows and see which skills loaded',
	}),
	listed_command({
		name: 'context',
		prompt_hint: '(prompt and AGENTS.md)',
		description:
			'Show what fills the context, and its AGENTS.md files',
	}),
	listed_command({
		name: 'trust',
		description: 'Decide whether to load this folder’s extensions',
	}),
	listed_command({
		name: 'watch',
		prompt_hint: '(start live widget)',
		takes_args: true,
		description: 'Pin a live widget; Tab lists the sources',
	}),
	listed_command({
		name: 'widgets',
		description: 'List live widgets',
	}),
	listed_command({
		name: 'pin',
		prompt_hint: 'id',
		takes_args: true,
		description: 'Move a live widget from a reply to the pinned area',
	}),
	listed_command({
		name: 'unwatch',
		prompt_hint: 'id',
		takes_args: true,
		description: 'Stop and unpin a widget by id (^X: the newest pin)',
	}),
	listed_command({
		name: 'model',
		prompt_hint: 'default (save for new chats)',
		description:
			'Choose a session model; /model default saves it for new sessions',
	}),
	listed_command({
		name: 'login',
		description: 'Add an API key or sign in to a provider',
		changes: true,
	}),
	listed_command({
		name: 'logout',
		description: 'Remove stored provider credentials',
		changes: true,
	}),
	listed_command({
		name: 'extensions',
		description: 'Show extension switches, loaded files and failures',
	}),
];

const skill_options = { changes: true, takes_args: true };

export function command_of(
	text: string,
	list: readonly Choice[] = commands,
) {
	const [, id, args = ''] = /^\/(\S*)(?:\s+([\s\S]*))?$/.exec(
		text.trim(),
	)!;

	if (id.startsWith(skill_prefix))
		return {
			id,
			args,
			skill: id.slice(skill_prefix.length),
			...skill_options,
		};

	const command = list.find((c) => c.id === id);

	return {
		id,
		args,
		changes: command?.changes,
		enabled: !id || !!command,
	};
}

export function commands_now(
	idle: boolean,
	list = commands,
	skills?: AgentInfo['skills'],
) {
	const entries = skills?.map(({ name, description }) =>
		listed_command({
			name: skill_prefix + name,
			description,
			...skill_options,
		}),
	);

	const options = entries?.length ? [...list, ...entries] : list;

	return idle
		? options
		: options.map((c) =>
				c.changes
					? {
							...c,
							description: c.description + ' (after the reply)',
						}
					: c,
			);
}

export const tools_help = {
	title: 'Workspace tools',
	summary:
		built_in_tool_names.length +
		' built in. Extensions can add more.',
	sections: [
		{
			title: 'Files and commands',
			rows: [
				{
					label: 'read',
					value: 'Read a file, optionally by line range.',
				},
				{ label: 'list', value: 'List directory entries.' },
				{
					label: 'edit_file / write_file',
					value: 'Change files immediately.',
				},
				{
					label: 'run_command',
					value: 'Run a shell command immediately.',
				},
				{
					label: 'start_task / task_status / cancel_task',
					value: 'Start, inspect or stop a background shell command.',
				},
				{
					label: 'codemode',
					value:
						'Run JavaScript with file, shell and extension tools.',
				},
			],
		},
		{
			title: 'Search and reference',
			rows: [
				{
					label: 'context_search / context_get',
					value: 'Find and read stored output.',
				},
				{
					label: 'search_sessions',
					value: 'Search earlier sessions in this workspace.',
				},
				{
					label: 'svarness_docs',
					value: 'Search offline guides and read matching sections.',
				},
			],
		},
		{
			title: 'Views and widgets',
			rows: [
				{
					label: 'create_view',
					value: 'Show a read-only view in a reply.',
				},
				{
					label: 'watch / read_widget',
					value: 'Start a live widget or read its value.',
				},
				{ label: 'pin / unwatch', value: 'Pin a widget or stop it.' },
			],
		},
	],
	actions: [
		{
			command: '/undo',
			description: 'Revert file changes from the last turn',
		},
	],
};

export function capabilities_summary(
	list: readonly Choice[] = commands,
) {
	const entries = list.flatMap(({ id, label, prompt_hint }) => {
		if (id.startsWith(skill_prefix)) return [];

		return prompt_hint ? `${label} ${prompt_hint}` : label;
	});

	entries.push(`/${skill_prefix}name [request] runs a skill`);

	return (
		'You run inside svarness, a terminal coding harness. ' +
		'User slash commands (not shell): ' +
		entries.join('; ') +
		'. @ searches files and folders (Ctrl+G previews, Enter inserts a path only). Drag in image paths. F2 opens settings. ' +
		'! and !! run immediately, even mid-reply. ! shares output next turn; !! keeps it local.'
	);
}
