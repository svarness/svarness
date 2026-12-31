import type {
	ExtensionEvents,
	ExtensionReplyAction,
	ExtensionSettingsGroup,
	HarnessApi,
	MentionProvider,
} from '@svarness/domain/harness-api';
import { themes, type Theme } from '@svarness/presentation';
import { dirname, resolve } from 'node:path';
import * as v from 'valibot';
import { registered_theme } from '../settings/registered-theme.ts';
import { ExtensionRedactions } from './credentials.ts';
import {
	duplicate_command,
	registered_command,
} from './registered/command.ts';
import { RegisteredTools } from './registered/tools.ts';

type Handlers = {
	[E in keyof ExtensionEvents]: ExtensionEvents[E][];
};

const provision_key = v.pipe(v.string(), v.nonEmpty());

type ResourceApi = Pick<
	HarnessApi,
	| 'provide'
	| 'register_usage_detail'
	| 'register_notice'
	| 'register_footer'
	| 'register_reply_action'
	| 'register_command'
	| 'register_skills'
	| 'register_settings_group'
	| 'register_tool_source'
	| 'register_theme'
>;

export class FileRegistrations {
	readonly file: string;
	readonly #published: readonly FileRegistrations[];
	readonly tools: RegisteredTools;
	readonly redactions = new ExtensionRedactions();
	mentions?: MentionProvider;
	footer?: Parameters<HarnessApi['register_footer']>[0];
	readonly reply_actions: ExtensionReplyAction[] = [];
	notice?: () => string;
	usage_detail?: (name: string) => string | undefined;
	indicator?: { text: string; session?: string };
	readonly commands = new Map<
		string,
		ReturnType<typeof registered_command>
	>();
	readonly skill_dirs: string[] = [];
	readonly groups: ExtensionSettingsGroup[] = [];
	readonly palettes: Theme[] = [];
	readonly ready: Handlers['ready'] = [];
	readonly session_start: Handlers['session_start'] = [];
	readonly session_end: Handlers['session_end'] = [];
	readonly user_sent: Handlers['user_sent'] = [];
	readonly blur: Handlers['blur'] = [];
	readonly keys: Handlers['key'] = [];
	readonly trust: Handlers['project_trust'] = [];
	readonly calls: Handlers['tool_call'] = [];
	readonly results: Handlers['tool_result'] = [];
	readonly transforms: Handlers['message_transform'] = [];
	readonly reports: Handlers['files_changed'] = [];
	readonly cleanup: Handlers['dispose'] = [];
	readonly #offers = new Map<string, unknown[]>();
	request?: string;
	decision?: boolean;

	constructor(file: string, published: readonly FileRegistrations[]) {
		this.file = file;
		this.#published = published;
		this.tools = new RegisteredTools(published);
	}

	readonly #handlers: Handlers = {
		tool_call: this.calls,
		tool_result: this.results,
		message_transform: this.transforms,
		files_changed: this.reports,
		key: this.keys,
		user_sent: this.user_sent,
		blur: this.blur,
		ready: this.ready,
		session_end: this.session_end,
		session_start: this.session_start,
		project_trust: this.trust,
		dispose: this.cleanup,
	};

	on<E extends keyof ExtensionEvents>(
		event: E,
		handler: ExtensionEvents[E],
	) {
		if (!Object.hasOwn(this.#handlers, event))
			throw new Error(`No event named ${event}.`);
		this.#handlers[event].push(handler);
	}

	provided(key: string): readonly unknown[] {
		return this.#offers.get(key) ?? [];
	}

	get discoverable() {
		return (
			this.commands.size > 0 ||
			!this.tools.empty ||
			this.skill_dirs.length > 0 ||
			this.#offers.size > 0 ||
			!!this.mentions ||
			!!this.footer ||
			this.reply_actions.length > 0 ||
			!!this.notice
		);
	}

	check() {
		for (const name of this.commands.keys())
			if (this.#published.some((other) => other.commands.has(name)))
				throw duplicate_command(name);
		this.tools.check();
	}

	resources(starting: () => boolean): ResourceApi {
		function during_setup(what: string) {
			if (!starting())
				throw new Error(`Register ${what} during setup.`);
		}

		return {
			provide: (key, value) => {
				if (!v.is(provision_key, key))
					throw new Error('Invalid provision key.');

				during_setup(`"${key}"`);
				const offers = this.#offers.get(key);

				if (offers) offers.push(value);
				else this.#offers.set(key, [value]);
			},
			register_footer: (read) => {
				during_setup('footer');
				this.footer = read;
			},
			register_reply_action: (action) => {
				during_setup('reply actions');
				this.reply_actions.push(action);
			},
			register_notice: (read) => {
				during_setup('notices');
				this.notice = read;
			},
			register_usage_detail: (read) => {
				during_setup('usage details');
				this.usage_detail = read;
			},
			register_command: (command) => {
				during_setup('commands');
				const entry = registered_command(command);
				const { name } = entry.command;

				if (this.commands.has(name)) throw duplicate_command(name);
				this.commands.set(name, entry);
			},
			register_settings_group: (group) => {
				during_setup('settings groups');
				this.groups.push(group);
			},
			register_skills: (path) => {
				during_setup('skills');

				if (
					typeof path !== 'string' ||
					!path.trim() ||
					path.includes('\0')
				)
					throw new Error('Invalid skills directory.');

				this.skill_dirs.push(resolve(dirname(this.file), path));
			},
			register_tool_source: (names, read) => {
				during_setup('tool sources');
				this.tools.reserve(names, read);
			},
			register_theme: (input) => {
				const theme = registered_theme(input);
				const taken = (other: Theme) => other.name === theme.name;

				if (
					themes.some(taken) ||
					this.palettes.some(taken) ||
					this.#published.some((f) => f.palettes.some(taken))
				)
					throw new Error(
						`Theme name "${theme.name}" is already taken.`,
					);
				this.palettes.push(theme);
			},
		};
	}
}
