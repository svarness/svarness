import { extension_ui } from '@svarness/app/extensions/forms';
import { ExtensionLoader } from '@svarness/app/extensions/load';
import { command_output } from '@svarness/app/extensions/registered/command';
import type { UserExtensions } from '@svarness/app/extensions/registry';
import {
	extension_attachments,
	extension_session,
	type CommandSession,
} from '@svarness/app/extensions/session';
import type { LiveContext } from '@svarness/app/extensions/types';
import type { Questions } from '@svarness/app/questions';
import type {
	CommandReport,
	ExtensionResult,
	ToolHooks,
} from '@svarness/domain';
import type { ExtensionContext } from '@svarness/domain/harness-api';
import { SvelteMap } from 'svelte/reactivity';
import { toStore } from 'svelte/store';
import {
	prompt_user,
	show_view,
	type ExtensionHost,
} from '../extension.ts';

const runtime_url = import.meta.url.endsWith('.ts')
	? new URL('../../main.ts', import.meta.url).href
	: import.meta.url;

export class UserSlot {
	readonly found: UserExtensions;
	readonly #loader: ExtensionLoader;
	readonly hooks: ToolHooks;
	readonly #cwd: string;
	readonly status = new SvelteMap<string, string>();
	#status_session?: AbortSignal;
	host?: Partial<ExtensionHost>;
	command_host?: CommandSession;
	session_signal?: () => AbortSignal;
	readonly #questions?: Questions;

	constructor(live: LiveContext) {
		this.#cwd = live.cwd;
		this.#questions = live.questions;
		this.#loader = new ExtensionLoader(live, runtime_url);
		this.found = this.#loader.found;
		this.found.current_session = (signal) => {
			if (!this.command_host) return;
			const session = this.session_signal?.();

			return extension_session(
				this.command_host,
				AbortSignal.any([
					this.found.signal,
					signal,
					...(session ? [session] : []),
				]),
			);
		};

		this.found.ui = (source, signal) =>
			this.context(signal, source).ui;
		this.hooks = this.#loader.hooks((signal, source) =>
			this.context(signal, source),
		);
	}

	get ready() {
		return this.#loader.ready;
	}

	load() {
		this.#loader.load();
	}

	info() {
		return this.#loader.info();
	}

	set notify(report: (text: string) => void) {
		this.found.notify = report;
	}

	get commands() {
		return this.found.commands;
	}

	context(
		turn: AbortSignal | undefined,
		source: string,
		after?: (() => void)[],
	): ExtensionContext {
		const signals = [this.found.signal];

		if (turn) signals.push(turn);
		const session = this.session_signal?.();

		if (session) signals.push(session);

		const signal =
			signals.length === 1 ? signals[0] : AbortSignal.any(signals);

		const id = this.found.identity(source);
		const open = this.host?.open_panel;
		const copy_text = this.host?.copy_text;
		const side_view = this.host?.side_view;

		const lifetime = (cancel?: AbortSignal) =>
			cancel ? AbortSignal.any([signal, cancel]) : signal;

		return {
			cwd: this.#cwd,
			signal,
			storage: this.#loader.settings.storage(id, signal),
			secrets: this.#loader.secrets(source, signal),
			composer: turn ? undefined : this.host?.draft?.(signal),
			attachments:
				!turn && this.command_host && this.host?.main?.()
					? extension_attachments(
							this.command_host,
							signal,
							() => !!this.host?.main?.(),
						)
					: undefined,
			session:
				after && this.command_host
					? extension_session(this.command_host, signal)
					: undefined,
			after_command(callback) {
				if (!after) throw new Error('Only commands can defer work.');
				after.push(callback);
			},
			ui: {
				...extension_ui(this.#questions, signal, (text) =>
					this.found.notify(text),
				),
				watch_theme: (listener) => {
					signal.throwIfAborted();
					const current = this.host?.theme;

					if (!current)
						throw new Error('No terminal theme available.');

					const stop = toStore(current).subscribe((theme) => {
						try {
							listener(structuredClone(theme));
						} catch (error) {
							this.found.notify(String(error));
						}
					});

					signal.addEventListener('abort', stop, { once: true });

					return () => {
						signal.removeEventListener('abort', stop);
						stop();
					};
				},
				copy_text:
					copy_text &&
					((text) => {
						signal.throwIfAborted();

						return copy_text(text);
					}),
				side_view:
					side_view &&
					((spec, cancel) => side_view(spec, lifetime(cancel))),
				view_conversation: (view) => {
					signal.throwIfAborted();

					if (!this.host?.view_conversation)
						throw new Error('Conversation view unavailable.');
					this.host.view_conversation(view, signal);
				},
				saved_conversations: () => {
					signal.throwIfAborted();

					return this.host?.saved_conversations?.() ?? [];
				},
				parent_conversation: () => {
					signal.throwIfAborted();

					return this.host?.parent_conversation?.();
				},
				resume_conversation: (id) => {
					signal.throwIfAborted();

					if (!this.host?.resume_conversation)
						throw new Error('Conversation unavailable.');
					this.host.resume_conversation(id);
				},
				panel: async (spec, cancel) => {
					if (!this.host?.open_panel) return;

					return prompt_user(
						this.host.open_panel,
						spec,
						lifetime(cancel),
					);
				},
				view:
					open &&
					((spec, cancel) => show_view(open, spec, lifetime(cancel))),
			},
			set_status: (text) => {
				if (signal.aborted) return;

				if (session && session !== this.#status_session) {
					this.#status_session = session;
					session.addEventListener(
						'abort',
						() => this.status.clear(),
						{ once: true },
					);
				}

				if (text) this.status.set(source, text);
				else this.status.delete(source);
			},
		};
	}

	describe(): CommandReport {
		const { loaded, failed } = this.info();
		const state = (on: boolean) => (on ? 'On' : 'Off');

		const rows = this.#loader.settings.list.map(
			({ label, active, enabled }) => ({
				label,
				value:
					state(active) +
					(active === enabled
						? ''
						: ' → ' + state(enabled) + ' after /reload'),
				tone:
					active !== enabled
						? ('warning' as const)
						: active
							? ('success' as const)
							: ('muted' as const),
			}),
		);

		return {
			title: 'Extensions',
			summary:
				loaded.length + ' loaded, ' + failed.length + ' failed',
			sections: [
				{ rows },
				...failed.map(({ file, error }) => ({
					title: 'Failed: ' + file,
					rows: [{ label: error, tone: 'danger' as const }],
				})),
				loaded.length
					? {
							title: 'Loaded files: ' + loaded.length,
							collapsed: true,
							rows: loaded.map((label) => ({ label })),
						}
					: { text: 'No extensions of your own are loaded.' },
			],
			actions: [
				{ command: 'F2', description: 'Change extensions' },
				{ command: '/reload', description: 'Apply changes' },
			],
		};
	}

	async report(files: readonly string[], signal: AbortSignal) {
		await this.ready;

		return this.found.report(files, (source) =>
			this.context(signal, source),
		);
	}

	async run(name: string, args: string): Promise<ExtensionResult> {
		const entry = this.found.command(name);

		if (!entry) return { kind: 'done' };
		const callbacks: (() => void)[] = [];
		const ctx = this.context(undefined, entry.file, callbacks);

		try {
			await this.ready;

			if (ctx.signal.aborted) return { kind: 'done' };
			const output = await entry.command.run(args, ctx);

			if (ctx.signal.aborted) return { kind: 'done' };

			const after = () => {
				for (const run of callbacks.splice(0)) {
					if (ctx.signal.aborted) break;
					run();
				}
			};

			const text = command_output(output);

			const result: ExtensionResult =
				text !== undefined
					? { kind: 'message', text }
					: { kind: 'done' };

			if (callbacks.length) result.after = after;

			return result;
		} catch (error) {
			if (!ctx.signal.aborted) {
				const message = `/${name} failed: ${String(error)}`;
				this.found.notify(
					this.command_host?.chat.redact?.(message) ?? message,
				);
			}
		}

		return { kind: 'done' };
	}
}

export function load_user_extensions(live: LiveContext) {
	const slot = new UserSlot(live);
	slot.load();

	return slot;
}
