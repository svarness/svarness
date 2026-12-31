import {
	error_text,
	request_totals,
	snapshot_text,
	user_turn_index,
	type Conversation,
} from '@svarness/core';
import type {
	ChatMessage,
	PinnedWidget,
	UsageScope,
} from '@svarness/domain';
import type { ExtensionSessionStart } from '@svarness/domain/harness-api';
import type { create_workspace_tools } from '@svarness/local';
import {
	codemode_sessions,
	type CodemodeEnvironment,
} from '@svarness/local';
import type {
	Database,
	open_context,
	open_history,
	open_observability,
} from '@svarness/store';
import { randomUUID } from 'node:crypto';
import { untrack } from 'svelte';
import { composer_library } from '../composer/library.ts';
import { bind_side_requests } from '../naming.ts';
import type { AppServices } from '../services.ts';
import type { SessionModel } from '../settings/session-model.svelte.ts';
import { open_url } from '../system.ts';
import { file_previews } from '../transcript/file-preview.ts';
import { restore_rounds, session_context } from './context.ts';
import { session_reports } from './trace.ts';

export type SessionStores = {
	transaction: <T>(
		run: () => T,
		mode?: Parameters<Database['transaction']>[1],
	) => T;
	session_model?: SessionModel;
	history: ReturnType<typeof open_history>;
	context: ReturnType<typeof open_context>;
	observability: ReturnType<typeof open_observability>;
	auto_name?: () => boolean;
};

function same_recorded_message(
	before: ChatMessage,
	after: ChatMessage,
) {
	if (before.role !== after.role) return false;

	if (before.text === after.text) return true;

	// Post-turn updates (reports, views, checks, background commands)
	// can update an assistant message's text without rewriting its turn.
	return (
		before.role === 'assistant' &&
		before.telemetry !== undefined &&
		after.telemetry !== undefined &&
		JSON.stringify(before.telemetry) ===
			JSON.stringify(after.telemetry)
	);
}

function forget_dropped_turns(
	observability: SessionStores['observability'],
	workspace: string,
	id: string,
	before: readonly ChatMessage[],
	after: readonly ChatMessage[],
) {
	let same = 0;

	while (
		same < before.length &&
		same < after.length &&
		same_recorded_message(before[same], after[same])
	)
		same++;

	if (same < before.length) {
		const previous = user_turn_index(before, same + 1);

		const next =
			same < after.length
				? user_turn_index(after, same + 1)
				: previous;

		observability.forget(
			workspace,
			id,
			Math.max(0, Math.min(previous, next)),
		);
	}
}

export function snapshot_messages(
	chat: Conversation,
	closing = false,
): ChatMessage[] {
	const messages = closing
		? interrupted_messages(chat)
		: chat.messages;

	const context = session_context(chat, messages);

	return messages.map((message, index) => ({
		...context(message, index),
		...snapshot_text(message),
		reads: $state.snapshot(message.reads),
		changes: $state.snapshot(message.changes),
		check: $state.snapshot(message.check),
		widgets: untrack(() => $state.snapshot(message.widgets)),
		views: $state.snapshot(message.views),
		commands: $state.snapshot(message.commands),
		delivery: $state.snapshot(message.delivery),
		telemetry: $state.snapshot(message.telemetry),
		images: $state.snapshot(message.images),
		compaction: $state.snapshot(message.compaction),
	}));
}

type SessionTools = Pick<
	Awaited<ReturnType<typeof create_workspace_tools>>,
	'list_files' | 'codemode' | 'read' | 'read_text' | 'read_image'
> & {
	/** Absent for callers that build no script environment, such as demos. */
	bind_codemode_environment?: (
		resolve: () => CodemodeEnvironment | undefined,
	) => void;
};

function tool_services(
	tools: SessionTools,
	signal: AbortSignal,
): Pick<
	AppServices,
	'list_files' | 'read_file' | 'read_image_preview' | 'open_url'
> {
	const until_closed = (request?: AbortSignal) =>
		request ? AbortSignal.any([signal, request]) : signal;

	return {
		list_files: (dir, request) =>
			tools.list_files(dir, until_closed(request)),
		...file_previews(tools, until_closed),
		open_url,
	};
}

function branch_snapshot(chat: Conversation, index: number | null) {
	chat.require_idle('changing sessions');
	const turn = index === null ? undefined : chat.turns[index];

	if (index !== null && !turn)
		throw new Error(`No turn ${index} to branch from.`);

	// A branch copies the transcript, never the running processes.
	const messages = snapshot_messages(chat, true);

	if (turn) messages.length = turn.at_message;

	return {
		messages,
		draft: turn?.user_text ?? '',
		images: $state.snapshot(turn?.user_images ?? []),
	};
}

function saved_transcript(
	history: SessionStores['history'],
	workspace: string,
	id: string,
) {
	const messages = history.load(workspace, id);

	if (!messages)
		throw new Error(
			'Session no longer available for this workspace.',
		);

	restore_rounds(messages);

	return messages;
}

function session_identity(
	{ history, session_model }: SessionStores,
	workspace: string,
) {
	const initial_id = randomUUID();
	let id = $state<string>(initial_id);
	let lifetime = new AbortController();
	let reason: ExtensionSessionStart['reason'] = 'new';
	session_model?.enter(history, workspace, initial_id);
	const agent = $derived(history.saved_agent(workspace, id));

	return {
		session_start: (): ExtensionSessionStart => ({
			id,
			workspace,
			reason,
			signal: lifetime.signal,
		}),
		services: {
			workspace,
			current_session: () => id,
			session_signal: () => lifetime.signal,
			agent_parent: () => agent?.parent,
			saved_agent_name: () => agent?.name,
		},
		enter(next: string, action: ExtensionSessionStart['reason']) {
			session_model?.enter(
				history,
				workspace,
				next,
				action !== 'new',
			);
			reason = action;
			id = next;
			const previous = lifetime;
			lifetime = new AbortController();
			previous.abort();
		},
		dispose: () => lifetime.abort(),
	};
}

function interrupted_messages(chat: Conversation) {
	const active =
		chat.phase === 'replying' ? chat.messages.at(-1) : undefined;

	return chat.closing_messages.map((message) =>
		message === active ||
		message.commands?.some((run) => run.status === 'running')
			? interrupted_reply(message, message === active)
			: message,
	);
}

function interrupted_reply(
	reply: ChatMessage,
	active: boolean,
): ChatMessage {
	const commands = reply.commands?.map((run) =>
		run.status === 'running'
			? { ...run, status: 'stopped' as const, exit_code: null }
			: run,
	);

	if (!active) return { ...reply, commands };

	return {
		...reply,
		commands,
		text: [reply.text, '_Stopped._'].filter(Boolean).join('\n\n'),
	};
}

function same_value(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;

	if (
		typeof a !== 'object' ||
		typeof b !== 'object' ||
		a === null ||
		b === null
	)
		return false;

	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b)) return false;

		if (a.length !== b.length) return false;

		for (let i = 0; i < a.length; i++)
			if (!same_value(a[i], b[i])) return false;

		return true;
	}

	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	const keys = Object.keys(left);

	if (keys.length !== Object.keys(right).length) return false;

	for (const key of keys)
		if (
			!Object.hasOwn(right, key) ||
			!same_value(left[key], right[key])
		)
			return false;

	return true;
}

function session_writer(
	chat: Conversation,
	{
		transaction,
		history,
		observability,
		session_model,
	}: SessionStores,
	workspace: string,
	current: () => string,
) {
	let saved_messages = $state.raw<ChatMessage[]>([]);
	let saved_pins: PinnedWidget[] = [];
	let error = $state<string>();
	const hooks: (() => void)[] = [];

	function write(closing: boolean) {
		const messages = snapshot_messages(chat, closing);
		const before = untrack(() => saved_messages);

		if (!messages.length && !before.length) return;
		const id = current();
		const pinned = chat.pins();
		const changed = !same_value(messages, before);
		const pins_changed = !same_value(pinned, saved_pins);

		if (!changed && !pins_changed) return;

		// Take the writer lock before history reads the title to avoid a stale WAL snapshot.
		const mark_model_saved = transaction(() => {
			let mark_saved;

			if (changed) {
				history.save(workspace, id, messages);
				mark_saved = session_model?.write_pending();
			}

			if (pins_changed) history.save_pins(workspace, id, pinned);

			return mark_saved;
		}, 'immediate');

		mark_model_saved?.();
		saved_pins = pinned;

		if (changed) {
			forget_dropped_turns(
				observability,
				workspace,
				id,
				before,
				messages,
			);
			saved_messages = messages;
			hooks.forEach((hook) => hook());
		}
	}

	function flush(closing = false) {
		if (
			!closing &&
			chat.phase !== 'idle' &&
			chat.phase !== 'checking'
		)
			return;

		try {
			write(closing);
			error = undefined;
		} catch (cause) {
			const message = `Session save failed: ${error_text(cause)}`;
			error = message;
			throw new Error(message, { cause });
		}
	}

	return {
		flush,
		// Commands need an immediate save. Reactive readers follow autosave
		// instead of writing session state while rendering a usage directive.
		prepare_usage: (scope: UsageScope) => {
			if (!$effect.tracking()) flush();

			if (scope === 'workspace' || chat.phase !== 'replying') return;

			const saved_count = saved_messages.length;

			// Steering can append several replies before the next save.
			const requests = chat.messages
				.slice(saved_count)
				.flatMap((message) => message.telemetry?.requests ?? []);

			return requests.length ? request_totals(requests) : undefined;
		},
		restored: () => {
			saved_messages = snapshot_messages(chat);
			saved_pins = chat.pins();
		},
		save_error: () => error,
		on_saved: (hook: () => void) => void hooks.push(hook),
	};
}

function bind_autosave(
	chat: Conversation,
	stores: SessionStores,
	workspace: string,
	current: () => string,
) {
	const { history, observability } = stores;
	const writer = session_writer(chat, stores, workspace, current);

	let name = $state('');

	const show_name = () =>
		(name = history.title(workspace, current())?.title ?? '');

	const { namer, stop_recording } = bind_side_requests({
		chat,
		observability,
		history,
		workspace,
		current,
		enabled: () => stores.auto_name?.() ?? false,
		on_named: show_name,
	});

	const stop_saving = $effect.root(() => {
		$effect(() => {
			try {
				writer.flush();
			} catch {
				return;
			}

			if (chat.phase !== 'idle') return;
			show_name();
			namer.consider(chat.messages);
		});
	});

	return {
		writer,
		namer,
		show_name,
		session_name: () => name,
		stop() {
			stop_saving();
			stop_recording();
			namer.cancel();
		},
	};
}

export function bind_session_services(
	chat: Conversation,
	stores: SessionStores,
	workspace: string,
	tools: SessionTools,
) {
	const { history, session_model } = stores;
	const controller = new AbortController();
	const identity = session_identity(stores, workspace);
	const current = identity.services.current_session;
	// Script data and measurements belong to one session, so a new or
	// resumed session never reads another one's store.
	const codemode = codemode_sessions();

	tools.bind_codemode_environment?.(() =>
		codemode.environment(current()),
	);
	const autosave = bind_autosave(chat, stores, workspace, current);

	const { flush, restored, save_error, on_saved, prepare_usage } =
		autosave.writer;

	const { namer, show_name, session_name } = autosave;

	function switch_to(
		next: string,
		messages: readonly ChatMessage[],
		reason: ExtensionSessionStart['reason'],
		pins: readonly PinnedWidget[] = [],
	) {
		chat.require_idle('changing sessions');
		chat.tasks.clear();
		flush();
		namer.cancel();
		chat.restore(messages, pins);
		identity.enter(next, reason);
		show_name();

		if (messages.length) namer.skip(next);
		restored();
	}

	const services: AppServices = {
		library: composer_library(workspace, history.library(workspace)),
		list_sessions(query) {
			flush();

			return history.list(workspace, query);
		},
		resume_session(selected) {
			flush();
			switch_to(
				selected,
				saved_transcript(history, workspace, selected),
				'resume',
				history.load_pins(workspace, selected),
			);
		},
		new_session: () => switch_to(randomUUID(), [], 'new'),
		...identity.services,
		session_name,
		save_error,
		codemode_measures: () => codemode.measures(current()),
		flush_session: flush,
		context_breakdown: () => chat.context_breakdown(),
		session_title: () => history.title(workspace, current()),
		rename_session(title) {
			const stored = history.set_title(
				workspace,
				current(),
				title,
				'manual',
			);

			session_model?.persist();
			show_name();

			return stored;
		},
		branch_session(index, name) {
			const { messages, ...draft } = branch_snapshot(chat, index);
			const from = current();
			const next = randomUUID();
			flush();
			history.branch(workspace, from, index, next, messages, name);

			const saved = saved_transcript(history, workspace, next);
			switch_to(next, saved, 'branch');

			return draft;
		},
		...tool_services(tools, controller.signal),
		...session_reports(stores, workspace, current, prepare_usage),
	};

	return {
		services,
		session_start: identity.session_start,
		on_saved,
		context: () => stores.context.store(workspace, current()),
		dispose() {
			chat.tasks.clear();
			identity.dispose();
			autosave.stop();
			controller.abort();
			flush(true);
		},
	};
}
