import type {
	ExtensionContext,
	ExtensionInbox,
	ExtensionKeyEvent,
	ExtensionReply,
	ExtensionSecrets,
	ExtensionSession,
	ExtensionSessionStart,
	HarnessApi,
	MessageTransformHandler,
} from '@svarness/domain/harness-api';
import type { Theme } from '@svarness/presentation';
import { createSubscriber } from 'svelte/reactivity';
import * as v from 'valibot';
import { ConversationScopes } from '../agent/slot.ts';
import { ExtensionSettings } from '../settings/extension/settings.svelte.ts';
import { open_url } from '../system.ts';
import { extension_event_bus } from './event-bus.ts';
import { extension_helpers } from './helpers.ts';
import { ExtensionKeys } from './keys.ts';
import {
	ExtensionLifecycle,
	type ExtensionContextFor,
} from './lifecycle.ts';
import { FileRegistrations } from './registrations.ts';
import {
	extension_tool_hooks,
	type ToolHookContext,
} from './tool-hooks.ts';
import type { LiveContext } from './types.ts';

type RegistryOptions = Pick<
	LiveContext,
	'trust' | 'interactive' | 'extensions'
> & {
	cwd?: string;
	config_dir?: string;
	runtime_url?: string;
};

export class UserExtensions {
	readonly #files: FileRegistrations[] = [];
	readonly #starting = new Set<FileRegistrations>();
	readonly #cwd: string;
	readonly #interactive: boolean;
	readonly #config_dir: string;
	readonly #runtime_url: string;
	readonly #settings: ExtensionSettings;
	readonly #trust: LiveContext['trust'];
	readonly #keys = new ExtensionKeys();
	readonly #draining = new Set<Promise<void>>();
	readonly #lifetime = new AbortController();
	readonly #events = extension_event_bus(this.signal, (message) =>
		this.notify(message),
	);
	readonly #lifecycle = new ExtensionLifecycle(
		this.#files,
		this.signal,
		this.#deliver.bind(this),
	);
	session?: () => ExtensionSessionStart;
	#update?: () => void;
	readonly #subscribe = createSubscriber((update) => {
		this.#update = update;

		return () => {
			this.#update = undefined;
		};
	});
	add_themes?: (registered: readonly Theme[]) => void;
	readonly #scopes = new Map<FileRegistrations, ConversationScopes>();
	start_conversations?: (
		scopes: ConversationScopes,
		excluded: readonly string[],
		owner: string,
	) => void;
	create_inbox?: <T>() => ExtensionInbox<T>;
	current_session?: (
		signal: AbortSignal,
	) => ExtensionSession | undefined;
	ui?: (
		source: string,
		signal: AbortSignal,
	) => ExtensionContext['ui'];
	secrets?: (source: string, signal: AbortSignal) => ExtensionSecrets;
	notify: (text: string) => void = () => {};

	readonly loaded: string[] = [];
	readonly failed: { file: string; error: string }[] = [];

	readonly package_ids = new Map<string, string>();

	identity(file: string) {
		return this.package_ids.get(file) ?? file;
	}

	constructor({
		cwd = process.cwd(),
		extensions = new ExtensionSettings(),
		trust,
		config_dir = cwd,
		interactive = true,
		runtime_url = import.meta.url,
	}: RegistryOptions = {}) {
		this.#runtime_url = runtime_url;
		this.#cwd = cwd;
		this.#config_dir = config_dir;
		this.#interactive = interactive;
		this.#settings = extensions;
		this.#trust = trust;

		if (trust) {
			const stop = trust.listen(() => {
				const trusted = trust.trusted() === true;

				for (const file of this.#starting) file.decision = trusted;

				for (const file of this.#files)
					this.#project_trust(file, trusted);
			});

			this.signal.addEventListener('abort', stop, { once: true });
		}
	}

	get signal() {
		return this.#lifetime.signal;
	}

	#registered<T>(get: (file: FileRegistrations) => T[]) {
		this.#subscribe();

		return this.#files.flatMap(get);
	}

	#conversations(file: FileRegistrations) {
		if (!this.start_conversations || !this.#files.includes(file))
			return;
		let scopes = this.#scopes.get(file);

		if (!scopes) {
			scopes = new ConversationScopes();
			this.start_conversations(
				scopes,
				file.tools.names,
				this.identity(file.file),
			);
			this.#scopes.set(file, scopes);
		}

		return scopes.scope;
	}

	saved() {
		for (const scopes of this.#scopes.values())
			scopes.saves?.saved_coordinator();
	}

	saved_status(id: string, name: string) {
		for (const scopes of this.#scopes.values()) {
			const status = scopes.saves?.saved_status(id, name);

			if (status) return status;
		}

		return undefined;
	}

	#display<T>(file: FileRegistrations, label: string, read: () => T) {
		try {
			return read();
		} catch {
			// Report outside the render that requested the contribution.
			queueMicrotask(() =>
				this.notify('Extension ' + label + ' failed: ' + file.file),
			);

			return undefined;
		}
	}

	get has_reply_actions() {
		this.#subscribe();

		return this.#files.some((file) => file.reply_actions.length > 0);
	}

	get footer() {
		this.#subscribe();

		for (const file of this.#files) {
			const item = this.#display(file, 'footer', () =>
				file.footer?.(),
			);

			if (item)
				return {
					text: item.text,
					click: () => {
						void this.#deliver(file.file, 'footer action', () =>
							item.click(),
						);
					},
				};
		}

		return undefined;
	}

	reply_actions(reply: ExtensionReply, context: ExtensionContextFor) {
		this.#subscribe();

		return this.#files.flatMap((file) =>
			file.reply_actions.flatMap((action) => {
				const visible = this.#display(
					file,
					'reply action visibility',
					() => action.visible?.(reply) ?? true,
				);

				if (!visible) return [];

				return [
					{
						label: action.label,
						click: () => {
							if (this.signal.aborted) return;

							void this.#deliver(file.file, 'reply action', () =>
								action.run(reply, context(file.file)),
							);
						},
					},
				];
			}),
		);
	}

	get notices() {
		return this.#registered((file) => {
			const text = this.#display(file, 'notice', () =>
				file.notice?.(),
			);

			return text ? [{ id: file.file, text }] : [];
		});
	}

	get mentions() {
		this.#subscribe();

		return this.#files.find((file) => file.mentions)?.mentions;
	}

	get mention_title() {
		this.#subscribe();

		const indicator = this.#files.find(
			(file) => file.mentions,
		)?.indicator;

		if (indicator?.session === this.session?.().id)
			return indicator?.text;

		return undefined;
	}

	usage_detail(name: string) {
		return this.#registered((file) => {
			const text = this.#display(file, 'usage detail', () =>
				file.usage_detail?.(name),
			);

			return text ? [text] : [];
		}).join(' • ');
	}

	get redactions() {
		if (this.signal.aborted) return [];

		return this.#files.flatMap((file) => file.redactions.values());
	}

	get skill_dirs() {
		return [...new Set(this.#registered((f) => f.skill_dirs))];
	}

	get tools() {
		return this.read_tools();
	}

	read_tools(name?: string) {
		return this.#registered(({ file, tools }) =>
			tools.read(
				(error) =>
					this.notify(
						`Extension tool source failed: ${file}: ${error}`,
					),
				name,
			),
		);
	}

	get commands() {
		return this.#registered(({ commands }) =>
			Array.from(commands.values(), ({ metadata }) => metadata),
		);
	}

	command(name: string) {
		this.#subscribe();

		for (const { file, commands } of this.#files) {
			const entry = commands.get(name);

			if (entry) return { file, command: entry.command };
		}

		return undefined;
	}

	async #deliver(file: string, label: string, run: () => void) {
		try {
			await Promise.resolve(run());
		} catch (error) {
			this.notify(
				`Extension ${label} failed: ${file}: ${String(error)}`,
			);
		}
	}

	#release({ file, cleanup, redactions }: FileRegistrations) {
		redactions.clear();

		for (const stop of cleanup.splice(0)) {
			const pending = this.#deliver(file, 'cleanup', stop);
			this.#draining.add(pending);
			void pending.finally(() => this.#draining.delete(pending));
		}
	}

	async drain() {
		this.dispose();
		await Promise.all(this.#draining);
	}

	dispose() {
		if (this.signal.aborted) return;
		this.#lifetime.abort();
		this.session = undefined;
		this.current_session = undefined;
		this.create_inbox = undefined;
		this.start_conversations = undefined;
		this.ui = undefined;
		this.blur();

		for (const file of this.#starting) this.#release(file);

		for (const file of this.#files.splice(0)) this.#release(file);

		for (const scope of this.#scopes.values())
			this.#draining.add(scope.dispose());
		this.#scopes.clear();
		this.#update?.();
		this.notify = () => {};
	}

	ready(context: ExtensionContextFor) {
		this.#lifecycle.ready(context, this.session);
	}

	async register(
		setup: (api: HarnessApi) => void | Promise<void>,
		source = '',
	) {
		if (this.signal.aborted) return;

		const file = new FileRegistrations(source, this.#files);

		const choices = this.#settings.choices(
			this.identity(source),
			(run) => void this.#deliver(source, 'setting change', run),
		);

		file.cleanup.push(() => choices.dispose());

		this.#starting.add(file);

		try {
			const result = setup(this.#api(file, choices.register));

			if (result) await result;

			if (this.signal.aborted) return;

			file.check();

			if (file.palettes.length) this.add_themes?.(file.palettes);

			for (const group of file.groups)
				file.cleanup.push(
					this.#settings.add_group(this.identity(source), group),
				);
			choices.publish();
			this.#files.push(file);

			if (file.discoverable) this.#update?.();
		} finally {
			this.#starting.delete(file);

			if (!this.#files.includes(file)) this.#release(file);
		}

		if (file.decision !== undefined)
			this.#project_trust(file, file.decision);

		if (file.request) this.#trust?.ask(file.request);
		this.#lifecycle.publish(file);
	}

	#secrets({ file }: FileRegistrations) {
		if (!this.secrets)
			throw new Error('Extension secrets are unavailable.');

		return this.secrets(file, this.signal);
	}

	#api(
		file: FileRegistrations,
		register_setting: HarnessApi['register_setting'],
	): HarnessApi {
		const starting = () => this.#starting.has(file);

		const resources = file.resources(starting);

		const on: HarnessApi['on'] = (event, handler) => {
			if (event === 'dispose') {
				file.on(event, handler);

				if (!active()) this.#release(file);

				return;
			}

			if (!active()) return;

			file.on(event, handler);

			if (!published()) return;

			if (event === 'ready') this.#lifecycle.run_ready(file);
			else if (event === 'session_start')
				this.#lifecycle.start(file, file.session_start.slice(-1));
		};

		const published = () => this.#files.includes(file);

		const secrets = () => this.#secrets(file);

		const active = () =>
			!this.signal.aborted && (starting() || published());

		const update = (
			...args: Parameters<typeof file.tools.update>
		) => {
			if (!active()) return;
			file.tools.update(...args);

			if (published()) this.#update?.();
		};

		return {
			runtime_url: this.#runtime_url,
			cwd: this.#cwd,
			session: (signal) => {
				signal.throwIfAborted();

				if (published() && !this.signal.aborted)
					return this.current_session?.(signal);

				return undefined;
			},
			conversations: () => this.#conversations(file),
			inbox: <T>() => {
				if (!published() || !this.create_inbox)
					throw new Error('No active conversation.');

				return this.create_inbox<T>();
			},
			invalidate: () => {
				if (published()) this.#update?.();
			},
			register_mentions: (provider) => {
				if (!starting())
					throw new Error('Register mentions during setup.');
				file.mentions = provider;

				return (text) => {
					if (!active()) return;
					file.indicator = text
						? { text, session: this.session?.().id }
						: undefined;

					if (published()) this.#update?.();
				};
			},
			config_dir: this.#config_dir,
			events: this.#events(file, published),
			interactive: this.#interactive,
			open_url: async (url) => active() && open_url(url),
			ui: (signal) => {
				signal.throwIfAborted();

				if (!this.ui || !published() || this.signal.aborted)
					throw new Error('Extension UI is unavailable.');

				return this.ui(file.file, signal);
			},
			trusted: () => active() && this.#trust?.trusted() === true,
			request_trust: (why) => {
				if (!active()) return;

				if (starting()) file.request = why;
				else this.#trust?.ask(why);
			},
			notify: (text) => {
				if (active()) this.notify(text);
			},
			on,
			register_redactions: (read) =>
				active() ? file.redactions.register(read) : () => {},
			...resources,
			get secrets() {
				return secrets();
			},
			provided: (key) =>
				active() ? this.#registered((f) => [...f.provided(key)]) : [],
			register_setting,
			register_tool: (tool) => update([tool], true),
			register_tools: (tools) => update(tools),
			helpers: extension_helpers(this.#config_dir),
		};
	}

	#project_trust(
		{ file, trust }: FileRegistrations,
		trusted: boolean,
	) {
		for (const handler of trust.slice())
			void this.#deliver(file, 'trust handler', () =>
				handler(trusted),
			);
	}

	user_sent() {
		for (const { file, user_sent } of this.#files)
			for (const handler of user_sent.slice())
				void this.#deliver(file, 'user submission handler', handler);
	}

	blur() {
		this.#keys.blur();

		for (const { file, blur } of this.#files)
			for (const handler of blur.slice())
				void this.#deliver(file, 'blur handler', handler);
	}

	key(
		event: ExtensionKeyEvent,
		context: ExtensionContextFor,
	): boolean {
		return this.#keys.dispatch(
			event,
			this.#files,
			context,
			this.notify,
		);
	}

	get message_transform(): MessageTransformHandler | undefined {
		if (!this.#files.some((file) => file.transforms.length)) return;

		return ({ user, assistant, stream, final }) => {
			for (const { file, transforms } of this.#files)
				for (const handler of transforms) {
					try {
						const next = handler({ user, assistant, stream, final });

						if (v.is(v.string(), next?.user)) user = next.user;

						if (v.is(v.string(), next?.assistant))
							assistant = next.assistant;
					} catch (error) {
						this.notify(
							`Extension message transform failed: ${file}: ${String(error)}`,
						);
					}
				}

			return { user, assistant };
		};
	}

	async report(
		files: readonly string[],
		context: ExtensionContextFor,
	) {
		const notes: string[] = [];

		for (const { file, reports } of this.#files)
			for (const handler of reports) {
				const ctx = context(file);

				if (ctx.signal.aborted) return undefined;

				try {
					const text = await handler({ files }, ctx);

					if (v.is(v.string(), text) && text.trim()) notes.push(text);
				} catch (error) {
					ctx.ui.notify(
						`Extension report failed: ${file}: ${String(error)}`,
					);
				}
			}

		return notes.join('\n\n') || undefined;
	}

	hooks(ready: () => Promise<void>, context: ToolHookContext) {
		return extension_tool_hooks(this.#files, ready, context);
	}
}
