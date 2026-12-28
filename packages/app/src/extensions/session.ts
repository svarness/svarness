import {
	error_text,
	QueuedMail,
	transcript_text,
	type Conversation,
	type ConversationOptions,
} from '@svarness/core';
import type {
	ExtraTool,
	ShellTask,
	UsageTotals,
} from '@svarness/domain';
import type {
	ExtensionContext,
	ExtensionSession,
	ExtensionToolCall,
} from '@svarness/domain/harness-api';
import {
	parse_model_id,
	task_tool_names,
	type ModelAccess,
	type run_call,
} from '@svarness/model';
import type { ObservabilityStore } from '@svarness/observability';
import {
	observe_mail,
	redaction_snapshot,
} from '@svarness/observability';
import type { AppServices } from '../services.ts';
import type { Settings } from '../settings/settings.svelte.ts';
import { extension_changes, extension_parts } from './reply.ts';
import { session_records } from './session-records.ts';

export type CommandSession = {
	session(): string | undefined;
	chat: Conversation;
	usage?(): UsageTotals;
	services?: Pick<
		AppServices,
		| 'session_name'
		| 'session_title'
		| 'rename_session'
		| 'workspace'
		| 'record_delivery'
		| 'session_signal'
	>;
	legacy?: ExtensionSession['legacy'];
	access: Pick<ModelAccess, 'configured' | 'models' | 'classify'>;
	settings: Pick<
		Settings,
		'session_model' | 'classifier' | 'requests'
	>;
	cwd?: string;
	log?: Pick<ObservabilityStore, 'model_history'>;
	trace?: AppServices['trace'];
	trust?: AppServices['trust'];
	tools?(name: string): readonly ExtraTool[];
	hooks?: ConversationOptions['hooks'];
	run_call: typeof run_call;
};

function command_calls(
	host: CommandSession,
	signal: AbortSignal,
	check: () => void,
): Pick<ExtensionSession, 'call_tool' | 'tasks'> {
	async function invoke(
		{ name, input: args }: ExtensionToolCall,
		kind: 'extension' | 'task',
		full_text: boolean,
	) {
		check();

		try {
			const input = Object.freeze(structuredClone({ ...args }));
			let extra_tools: ExtraTool[] | undefined;

			if (kind === 'extension') {
				const tool = host
					.tools?.(name)
					?.find((candidate) => candidate.name === name);

				if (!tool) throw new Error(`${name} is unavailable.`);
				tool.check_command?.(structuredClone(input));
				// An extension can call a tool the model reaches only by script.
				extra_tools = [{ ...tool, codemode: 'also' }];
			}

			const { result, data } = await host.run_call(
				{
					type: 'toolCall',
					id: crypto.randomUUID(),
					name,
					arguments: input,
				},
				{
					messages: [],
					on_event() {},
					signal,
					hooks: host.hooks?.(),
					extra_tools,
					full_text,
					...(kind === 'task' && {
						script: true,
						on_task: host.chat.run_task.bind(host.chat),
					}),
				},
				check,
			);

			check();
			const block = result.content[0];
			const text = block?.type === 'text' ? block.text : '';

			// A result hook can replace a task snapshot with text.
			if (result.isError || (kind === 'task' && data === undefined))
				throw new Error(text);

			return { text, data };
		} catch (error) {
			check();
			const text = error_text(error);

			throw new Error(host.chat.redact?.(text) ?? text);
		}
	}

	async function task(
		action: keyof typeof task_tool_names,
		input: ExtensionToolCall['input'],
	) {
		const name = task_tool_names[action];
		const { data } = await invoke({ name, input }, 'task', true);

		// SAFETY: Only task tools run here. They return a ShellTask, and
		// invoke rejects if a hook removes the structured result.
		return Object.freeze({ ...(data as ShellTask) });
	}

	const status = (id: string) => task('status', { id });

	return {
		async call_tool(name, input = {}, options) {
			const { text } = await invoke(
				{ name, input },
				'extension',
				options?.structured === true,
			);

			return text;
		},
		tasks: {
			start: (request) => task('start', request),
			status,
			cancel: (id) => task('cancel', { id }),
			async list() {
				check();

				// Read each snapshot through the same hooks as a direct status call.
				const visible = host.chat.tasks.items.filter(
					(item) => item.bang !== '!!',
				);

				const snapshots = await Promise.all(
					visible.map(({ id }) => status(id)),
				);

				check();

				return Object.freeze(snapshots);
			},
		},
	};
}

function command_history(
	chat: Conversation,
	options?: Parameters<ExtensionSession['history']>[0],
) {
	const mask = chat.redact && redaction_snapshot(chat.redact);

	return Object.freeze(
		chat.messages.map((message) => {
			const text = transcript_text(message);

			return Object.freeze({
				role: message.role,
				text: mask?.(text) ?? text,
				...(options?.structured && extension_parts(message, mask)),
				...(options?.changes && extension_changes(message, mask)),
			});
		}),
	);
}

const selected_model = ({
	settings,
}: Pick<CommandSession, 'settings'>) =>
	Object.freeze(settings.session_model.effective());

export async function configured_models(
	access: Pick<ModelAccess, 'configured' | 'models'>,
	after_lookup?: () => void,
) {
	try {
		const configured = await access.configured();
		after_lookup?.();

		const models = configured.flatMap(({ provider }) =>
			access
				.models(provider)
				.map(({ id, name, thinking, context_window }) =>
					Object.freeze({
						provider,
						id,
						name,
						thinking: Object.freeze([...thinking]),
						...(context_window !== undefined && { context_window }),
					}),
				),
		);

		return Object.freeze(models);
	} catch {
		// Credential errors can include the private auth file path.
		throw new Error('Cannot list configured models.');
	}
}

export function extension_attachments(
	host: Pick<CommandSession, 'settings' | 'chat' | 'session'>,
	signal: AbortSignal,
	focused: () => boolean,
): ExtensionContext['attachments'] {
	const { provider, model } = selected_model(host);
	const { chat } = host;

	if (!provider || !model || chat.phase !== 'idle') return;
	const id = host.session();
	const messages = chat.messages;
	const last = messages.at(-1);

	return {
		provider,
		model,
		async send(text, part, options) {
			signal.throwIfAborted();
			const current = selected_model(host);

			if (
				!focused() ||
				host.session() !== id ||
				chat.messages !== messages ||
				messages.at(-1) !== last ||
				current.model !== model ||
				current.provider !== provider
			)
				throw new Error(
					'The conversation changed. Attachment not sent.',
				);
			chat.require_idle('sending an attachment');

			const sent = await chat.send_batch([{ text }], {
				provider,
				model,
				part: structuredClone(part),
				model_text: options?.model_text,
			});

			if (!sent)
				throw new Error(chat.error || 'Attachment not sent.');
		},
	};
}

export function extension_session(
	host: CommandSession,
	signal: AbortSignal,
): ExtensionSession {
	const id = host.session();

	let queue: QueuedMail<string> | undefined;

	function check() {
		signal.throwIfAborted();

		if (host.session() !== id) throw new Error('Session changed.');
	}

	return {
		...command_calls(host, signal, check),
		id() {
			check();

			return id;
		},
		identity() {
			check();

			if (!host.services || !id)
				throw new Error('No active session.');

			return {
				id,
				workspace: host.services.workspace,
				name: host.services.session_name?.() || 'Untitled',
			};
		},
		title() {
			check();

			return host.services?.session_title()?.title;
		},
		rename(title) {
			check();

			if (!host.services) throw new Error('No active session.');

			return host.services.rename_session(title);
		},
		enqueue(text, receipt, display) {
			check();

			if (!queue) {
				queue = new QueuedMail(host.chat);
				const lifetime = host.services?.session_signal?.() ?? signal;
				lifetime.addEventListener('abort', queue.interrupt, {
					once: true,
				});
			}

			// Extension mail remains a delivery even without a display override.
			queue.deliver(text, text, {}, receipt, display);
		},
		record_delivery(channel, post, recipient, outcome) {
			// A queued message may settle after the initiating call has ended.
			if (host.services && id)
				observe_mail(host.services, channel)(
					id,
					post,
					recipient,
					outcome,
				);
		},
		legacy(key, destination) {
			check();

			if (!host.legacy)
				throw new Error('Legacy data is unavailable.');

			return host.legacy(key, destination);
		},
		usage() {
			check();

			if (!host.usage) throw new Error('Usage is unavailable.');

			return Object.freeze({ ...host.usage() });
		},
		history(options) {
			check();

			return command_history(host.chat, options);
		},
		model() {
			check();

			return selected_model(host);
		},
		async classify({ state, questions, signal: cancel }) {
			const selection = parse_model_id(host.settings.classifier);

			const lifetime = cancel
				? AbortSignal.any([signal, cancel])
				: signal;

			if (!selection || lifetime.aborted || host.session() !== id)
				return;

			const answers = await host.access.classify(
				selection,
				{ state, questions },
				{
					signal: lifetime,
					settings: host.settings.requests(),
					record: host.chat.side.recorder('classifier', id),
				},
			);

			if (!lifetime.aborted && host.session() === id) return answers;
		},
		async models() {
			check();

			try {
				return await configured_models(host.access, check);
			} finally {
				check();
			}
		},
		...session_records(host, signal, check),
	};
}
