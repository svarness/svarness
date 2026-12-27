import type { Conversation } from '@svarness/core';
import type { ExtensionResult } from '@svarness/domain';
import type { NoticeContent } from '@svarness/presentation';
import { context_report, skills_report } from '../agent/commands.ts';
import { reload_command } from '../reload.ts';
import type { AppServices, ModelServices } from '../services.ts';
import type { Settings } from '../settings/settings.svelte.ts';
import { trust_command } from '../trust.ts';
import { usage_notice } from '../usage-text.ts';
import {
	command_of,
	message,
	tools_help,
	type Choice,
} from './commands.ts';
import { observability_command } from './observability-command.ts';
import {
	login_command,
	logout_command,
	model_command,
} from './provider-commands.ts';
import {
	compact_command,
	fork_command,
	history_command,
	name_command,
	new_session_command,
	rewind_command,
	session_command,
	undo_command,
} from './session-commands.ts';
import { suggest_command } from './setting-commands.ts';
import { skill_command } from './skill-command.ts';
import { storage_notice } from './storage-command.ts';
import { task_command } from './task-command.ts';
import {
	pin_command,
	unwatch_command,
	watch_command,
	widgets_command,
} from './widget-commands.ts';

export type SlashResult =
	| {
			kind:
				| 'help'
				| 'theme'
				| 'settings'
				| 'rewind'
				| 'trace'
				| 'tasks'
				| 'login';
	  }
	| ExtensionResult
	| { kind: 'message'; text: NoticeContent }
	| { kind: 'history'; options: Choice[] }
	| {
			kind: 'pick';
			pick: 'model' | 'logout';
			title: string;
			options: Choice[];
	  };

type CommandExtensions = {
	readonly commands: readonly Choice[];
	run(
		name: string,
		args: string,
	): Promise<ExtensionResult> | undefined;
};

export async function run_command(
	text: string,
	chat: Conversation,
	settings: Settings,
	services?: AppServices,
	models?: ModelServices,
	extensions?: CommandExtensions,
): Promise<SlashResult> {
	const command = command_of(text, extensions?.commands);
	const { id: name, args } = command;

	if ('skill' in command)
		return skill_command(
			chat,
			services?.agent_info?.(),
			command.skill,
			args,
		);

	if (!command.enabled) throw unknown_command(name);
	const own = extensions?.run(name, args);

	if (own) return own;

	return run_core_command(
		name,
		args,
		chat,
		settings,
		services,
		models,
	);
}

function run_core_command(
	name: string,
	args: string,
	chat: Conversation,
	settings: Settings,
	services?: AppServices,
	models?: ModelServices,
): SlashResult | Promise<SlashResult> {
	switch (name) {
		case '':
		case 'help':
			return { kind: 'help' };
		case 'theme':
			return { kind: 'theme' };
		case 'settings':
			return { kind: 'settings' };
		case 'model':
			return model_command(args.trim(), settings, models);
		case 'login':
			return login_command(models);
		case 'logout':
			return logout_command(args, models);

		case 'suggest':
			return suggest_command(args, settings);

		case 'tools':
			return { kind: 'message', text: tools_help };
		case 'tasks':
			return task_command(args, chat);
		case 'history':
		case 'resume':
			return history_command(services);
		case 'new':
			return new_session_command(services);
		case 'fork':
			return fork_command(args, chat, services);
		case 'session':
			return session_command(services);
		case 'name':
			return name_command(args, services);
		case 'reload':
			return reload_command(services);

		case 'undo':
			return undo_command(chat);
		case 'compact':
			return compact_command(args, chat);

		case 'rewind':
			return rewind_command(chat);
		case 'usage':
			if (!services) throw new Error('Usage history unavailable.');

			return message(usage_notice(services, chat.messages));

		case 'observability':
			return observability_command(services, args, chat.phase);
		case 'storage':
			return message(storage_notice(services, args));
		case 'skills':
			return message(
				skills_report(services?.agent_info?.(), chat.messages),
			);
		case 'context':
			return message(
				context_report(services, settings.project_context === 'on'),
			);
		case 'trust':
			return message(trust_command(services?.trust));

		case 'watch':
			return watch_command(args, chat);

		case 'widgets':
			return widgets_command(chat);
		case 'pin':
			return pin_command(args, chat);

		case 'unwatch':
			return unwatch_command(args, chat);

		default:
			throw unknown_command(name);
	}
}

const unknown_command = (name: string) =>
	new Error(`Unknown command /${name}. Type /help to browse.`);
