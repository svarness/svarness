import type {
	ChatMessage,
	ChatModel,
	ConversationPhase,
	ImageAttachment,
	PinnedWidget,
	QueueKind,
	QueueMail,
	ReplyEnd,
	ShellTaskRequest,
	TurnAttachment,
	UserInput,
	WidgetRecord,
	WidgetSource,
} from '@svarness/domain';
import { last_request, task_wakes } from '@svarness/domain';
import { revert_all, type RevertSummary } from './change/run.ts';
import {
	apply_compaction,
	model_message,
	once_per_request,
	plan_compaction,
	sent_messages,
	turn_compactor,
	write_compaction,
	type AttachedTurn,
} from './compaction.ts';
import { ComposerShell } from './composer-shell.svelte.ts';
import type { ConversationOptions } from './conversation-options.ts';
import { MessageQueue } from './queue.svelte.ts';
import { QueuedMail } from './queued-mail.svelte.ts';
import { reply_ports } from './reply/ports.ts';
import { ShellTasks, task_summary } from './shell-tasks.svelte.ts';
import { SideRequests } from './side-requests.ts';
import {
	empty_reply,
	joined_message,
	untouched,
} from './steering.ts';
import { Suggestion } from './suggest.svelte.ts';
import { end_thinking } from './thinking-time.ts';
import { error_text } from './tool-failure.ts';
import { restore_transcript } from './transcript.ts';
import { append_report, applied_paths } from './turn/checks.ts';
import { report_revert } from './turn/outcomes.ts';
import { build_turns } from './turns.ts';
import {
	add_reply_widget,
	checked_source,
	restart_pins,
} from './widget-port.ts';
import { Widget } from './widget.svelte.ts';

const redirect = new DOMException('Send now', 'AbortError');
const budget_stop = new DOMException(
	'Cost limit reached',
	'AbortError',
);

function format_cost(usd: number) {
	return `$${usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;
}

function budget_note(max_cost: number) {
	return `Stopped: reached --max-cost ${format_cost(max_cost)}.`;
}

export class Conversation {
	messages = $state<ChatMessage[]>([]);
	phase = $state<ConversationPhase>('idle');
	activity = $state.raw<{ name: string; started_at: number }>();
	error = $state<string>();
	run_started_at = $state<number>();
	turns = $derived(build_turns(this.messages));
	widgets = $state.raw<Widget[]>([]);
	readonly queue: MessageQueue;
	readonly tasks: ShellTasks;
	readonly #task_mail = new QueuedMail<string>(this);
	readonly #reply_listeners = new Set<(event: ReplyEnd) => void>();
	queue_paused?: () => boolean;
	run_queued_command?: (text: string) => Promise<void> | void;
	readonly can_write: boolean;
	readonly can_run: boolean;

	#model: ChatModel;
	readonly #options: ConversationOptions;
	#turn?: AbortController;
	#disposed = false;
	#suggestion: Suggestion;
	readonly side: SideRequests;
	#compaction_due = once_per_request();
	readonly sources: readonly WidgetSource[];
	#shell = new ComposerShell();
	readonly display_messages = $derived(
		this.#shell.display(this.messages),
	);
	readonly shell_running = $derived(
		this.#shell.started_at !== undefined,
	);
	readonly closing_messages = $derived(
		this.#shell.closing(this.messages),
	);
	#next_widget = 1;
	readonly redact: ConversationOptions['redact'];
	#records = new Map<number, WidgetRecord>();
	#reply?: ChatMessage;

	constructor(options: ConversationOptions) {
		this.#model = options.model;
		this.redact = options.redact;
		this.side = new SideRequests(options.model);
		this.#suggestion = new Suggestion(
			options.model,
			() =>
				!this.#disposed &&
				this.phase === 'idle' &&
				!this.queue.items.length,
			this.side.recorder('suggestion'),
		);
		this.#options = options;
		this.queue = new MessageQueue(options.queue_modes);
		this.sources = options.sources ?? [];
		this.can_write = !!options.writer;
		this.can_run = !!options.shell;
		this.tasks = new ShellTasks(options.shell, options.redact);
		this.tasks.on_complete((task) => {
			if (!task_wakes(task)) return;
			const body = task_summary(task);

			this.#task_mail.deliver(task.id, body, {
				display: {
					sender: 'Shell',
					body,
					heading: 'Background task finished',
				},
			});
		});
	}

	on_reply_end(listener: (event: ReplyEnd) => void) {
		this.#reply_listeners.add(listener);

		return () => void this.#reply_listeners.delete(listener);
	}

	send(
		text: string,
		images?: readonly ImageAttachment[],
		commands?: UserInput['commands'],
	) {
		return this.send_batch([{ text, images, commands }]);
	}

	async send_batch(
		items: readonly UserInput[],
		attachment?: TurnAttachment,
	) {
		if (this.#disposed || this.phase !== 'idle') return;
		const user = joined_message(items);

		if (!user.text) return;
		this.dismiss_suggestion();
		this.error = undefined;
		this.phase = 'replying';
		this.run_started_at = Date.now();

		return this.#respond(user, [], attachment);
	}

	async #respond(
		user: ChatMessage,
		replies: ChatMessage[],
		attachment?: TurnAttachment,
	): Promise<boolean | undefined> {
		const { report, max_cost } = this.#options;
		const first = this.#append(user, replies);

		const attached = attachment && {
			owner: this.messages.at(-2)!,
			attachment,
		};

		const history = sent_messages(
			this.messages.slice(0, -1),
			attached,
		);

		let reply = first;
		let status: ReplyEnd['status'] = 'completed';
		const at = () => reply;
		const turn = (this.#turn = new AbortController());
		const { signal } = turn;
		const live = () => this.#turn === turn && !this.#disposed;

		if (max_cost !== undefined && this.#spent() >= max_cost) {
			first.text = budget_note(max_cost);
			this.#settle(turn, {
				status: 'stopped',
				changed_files: 0,
				text: first.text,
			});

			return true;
		}

		try {
			await this.#model.reply({
				messages: $state.snapshot(history),
				signal,
				steer: () => {
					if (!live() || signal.aborted) return [];
					const taken = this.queue.take_steering();

					if (!taken.length) return [];
					const update = joined_message(taken);
					reply = this.#append(update, replies);

					return [model_message(update)];
				},
				compact: this.#compact_turn(live, signal, attached),
				...reply_ports(this, this.#options, at, live, signal, {
					attached,
					on_request: () => {
						if (
							max_cost !== undefined &&
							live() &&
							!signal.aborted &&
							this.#spent() >= max_cost
						)
							turn.abort(budget_stop);
					},
				}),
			});
			signal.throwIfAborted();
		} catch (error) {
			if (!live()) return;

			if (signal.reason === redirect) {
				this.activity = undefined;
				const update = this.queue.take_redirect();

				if (update.length) {
					const next = this.#respond(joined_message(update), replies);
					await this.queue.restore_if_unsent(update, next);

					return true;
				}
			}

			status = 'failed';

			if (signal.aborted) {
				const note =
					signal.reason === budget_stop && max_cost !== undefined
						? budget_note(max_cost)
						: '_Stopped._';

				reply.text += reply.text ? `\n\n${note}` : note;
			} else if (this.messages.at(-2)?.compaction) {
				// The message holds the summary of the turns before it, so it
				// stays.
				reply.text ||= '_The request failed._';
				this.error = error_text(error);
			} else if (reply === first && untouched(reply, user)) {
				this.messages.splice(-2, 2);
				this.#prune();
				this.error = error_text(error);

				this.#settle(turn, { status, changed_files: 0, text: '' });

				return false;
			} else this.error = error_text(error);
		}

		if (!live()) return;
		this.activity = undefined;

		const files = applied_paths(replies);
		// Only the final response, before any extension report.
		const text = reply.text.slice(reply.tool_context?.text_end);

		if (report && files.length && !signal.aborted) {
			this.phase = 'checking';
			await append_report(report, files, reply, signal, live);
		}

		this.#settle(turn, {
			status: signal.aborted ? 'stopped' : status,
			changed_files: files.length,
			text,
		});

		return true;
	}

	#spent() {
		if (this.#options.session_cost)
			return this.#options.session_cost();
		let total = 0;

		for (const message of this.messages)
			for (const request of message.telemetry?.requests ?? [])
				total += request.cost_usd ?? 0;

		return total;
	}

	context_breakdown() {
		return (
			last_request(this.messages)?.breakdown ??
			this.#model.breakdown?.(this.messages)
		);
	}

	#compact_turn(
		live: () => boolean,
		signal: AbortSignal,
		attached?: AttachedTurn,
	) {
		const settings = this.#options.compaction;

		// Count steering messages, but never cut past the attachment's owner.
		const keep_from =
			attached && this.messages.indexOf(attached.owner);

		return turn_compactor(
			(added) =>
				live() && settings?.().enabled
					? plan_compaction(
							$state.snapshot(this.messages),
							this.#model,
							{
								settings: settings(),
								force: added === undefined,
								keep_from,
								added,
							},
						)
					: undefined,
			async (plan) => {
				this.activity = { name: 'compact', started_at: Date.now() };

				try {
					const compaction = await write_compaction({
						messages: $state.snapshot(this.messages),
						plan,
						side: this.side,
						pinned: this.pinned,
						signal,
					});

					signal.throwIfAborted();
					apply_compaction(this.messages, plan, compaction);
				} finally {
					if (live()) this.activity = undefined;
				}

				const messages = this.messages.slice();

				// Of the reply being written, send only its tool rounds.
				if (!messages.at(-1)?.tool_context) messages.pop();

				const sent = $state.snapshot(
					sent_messages(messages, attached),
				);

				const last = sent.at(-1);

				if (last?.role === 'assistant') last.text = '';

				return sent;
			},
			signal,
		);
	}

	async compact(focus?: string, force = true) {
		this.require_idle('compacting');
		const messages: ChatMessage[] = $state.snapshot(this.messages);

		const plan = plan_compaction(messages, this.#model, {
			settings: this.#options.compaction?.(),
			force,
		});

		if (!plan) return undefined;
		const turn = (this.#turn = new AbortController());
		this.phase = 'compacting';

		try {
			const compaction = await write_compaction({
				messages,
				plan,
				side: this.side,
				focus,
				pinned: this.pinned,
				signal: turn.signal,
			});

			if (this.#turn === turn && !this.#disposed)
				apply_compaction(this.messages, plan, compaction);

			return compaction;
		} finally {
			this.#settle(turn);
		}
	}

	run_task(
		request: ShellTaskRequest,
		signal: AbortSignal,
		reply?: ChatMessage,
	) {
		return this.tasks.call(request, signal, reply);
	}

	async run_bang(text: string) {
		const { shell } = this.#options;

		if (this.#disposed || !shell)
			throw new Error('Shell commands are unavailable.');
		this.dismiss_suggestion();
		const running = this.#shell.run(text, this.tasks);

		if (this.phase === 'idle') {
			this.phase = 'shell';
			this.error = undefined;
			this.run_started_at = this.#shell.started_at;
		}

		try {
			await running;
		} catch (error) {
			this.error = error_text(error);
		} finally {
			this.#settle();
		}
	}

	#settle(
		turn?: AbortController,
		result?: Omit<ReplyEnd, 'queued' | 'elapsed_ms'>,
	) {
		if (this.#turn !== turn || this.#disposed) return;

		if (this.#reply) end_thinking(this.#reply);
		this.#turn = undefined;
		this.#reply = undefined;
		this.activity = undefined;
		this.queue.settle();
		const started = this.run_started_at;
		this.#shell.flush(this.messages);
		this.run_started_at = this.#shell.started_at;
		this.phase = this.shell_running ? 'shell' : 'idle';

		if (this.phase === 'idle') this.resume_queue();

		if (result) {
			const event: ReplyEnd = {
				...result,
				elapsed_ms: started === undefined ? 0 : Date.now() - started,
				queued: this.queue.items.length,
			};

			for (const listener of this.#reply_listeners) listener(event);
		}
	}

	dismiss_suggestion() {
		this.#suggestion.dismiss();
	}

	#append(user: ChatMessage, replies: ChatMessage[]) {
		if (this.#reply) end_thinking(this.#reply);
		this.messages.push(user, empty_reply(user));
		this.#reply = this.messages.at(-1)!;
		replies.push(this.#reply);

		return this.#reply;
	}

	enqueue(
		text: string,
		images?: readonly ImageAttachment[],
		kind: QueueKind = 'message',
		before?: number,
		mail?: QueueMail,
	) {
		if (kind === 'steer' && this.phase !== 'replying')
			kind = 'message';

		const item = this.queue.add(text, images, kind, before, mail);

		if (this.phase === 'idle') this.resume_queue();

		return item;
	}

	send_now() {
		if (this.phase === 'replying' && this.queue.items.length)
			this.#turn?.abort(redirect);
	}

	resume_queue() {
		void this.queue.drain(async () => {
			if (
				this.#disposed ||
				this.phase !== 'idle' ||
				this.error ||
				this.queue_paused?.()
			)
				return false;

			if (
				!this.queue.items.length &&
				this.display_messages.at(-1)?.role !== 'assistant'
			)
				return false;
			const settings = this.#options.compaction?.();

			if (this.#compaction_due(this.messages, settings)) {
				await this.compact(undefined, false).catch((error) => {
					if (!this.#disposed)
						this.error = `Compaction failed: ${error_text(error)}`;
				});
			} else if (this.queue.items.length)
				await this.queue.send_next(this);
			else {
				void this.#suggestion.offer(
					$state.snapshot(this.messages),
					true,
				);

				return false;
			}

			return true;
		});
	}

	get pinned(): Widget[] {
		return this.widgets.filter((w) => w.pinned);
	}

	get suggestion(): string {
		return this.#suggestion.text;
	}

	pins(): PinnedWidget[] {
		return this.pinned.map((w) => ({
			source: w.source,
			args: { ...w.args },
			...(this.#records.has(w.id) && {
				reply_id: this.#records.get(w.id)!.id,
			}),
		}));
	}

	watch(source: string, args: Record<string, string> = {}): Widget {
		if (this.#disposed)
			throw new Error('The conversation has ended.');
		const found = checked_source(this.sources, source, args);

		const reply = this.phase === 'replying' ? this.#reply : undefined;
		const id = this.#next_widget++;
		let record: WidgetRecord | undefined;

		const widget = new Widget(id, found, args, {
			in_reply: !!reply,
			on_change: (w) => {
				if (!record) return;
				record.value = w.value;
				record.updated_at = w.updated_at;
				record.live = w.live;
			},
		});

		widget.pinned = !reply;
		this.widgets = [...this.widgets, widget];

		if (reply) {
			record = add_reply_widget(reply, widget);

			if (record) this.#records.set(id, record);
		}

		return widget;
	}

	pin(id: number): boolean {
		const widget = this.widgets.find((w) => w.id === id);

		if (!widget) return false;
		widget.pinned = true;
		const record = this.#records.get(id);

		if (record) record.pinned = true;

		return true;
	}

	unwatch(id: number): boolean {
		const widget = this.widgets.find((w) => w.id === id);

		if (!widget) return false;
		widget.stop();
		widget.pinned = false;
		const record = this.#records.get(id);

		if (record) record.pinned = false;
		this.#records.delete(id);
		this.widgets = this.widgets.filter((w) => w !== widget);

		return true;
	}

	#stop_widgets() {
		const all = this.widgets;
		this.widgets = [];
		this.#records.clear();

		for (const widget of all) widget.stop();
	}

	#prune() {
		const kept = new Set(
			this.messages.flatMap((m) => m.widgets?.map((w) => w.id) ?? []),
		);

		for (const widget of this.widgets)
			if (widget.in_reply && !kept.has(widget.id))
				this.unwatch(widget.id);
	}

	stop() {
		if (!this.#shell.stop()) this.#turn?.abort();
	}

	async undo(): Promise<RevertSummary> {
		this.require_idle('undoing');
		const turn = this.turns.findLast((t) => t.changes_applied);
		const summary = await this.#revert_from(turn?.at_message);

		if (turn && !this.#disposed)
			report_revert(this.#model, [turn], 'undo', true, summary);

		return summary;
	}

	async rewind(
		turn_index: number,
		{ files }: { files: boolean },
	): Promise<{
		draft: string;
		images: ImageAttachment[];
		summary: RevertSummary;
	}> {
		this.require_idle('rewinding');
		const turn = this.turns[turn_index];

		if (!turn) throw new Error(`No turn ${turn_index} to rewind to.`);

		const images: ImageAttachment[] = $state.snapshot(
			turn.user_images,
		);

		const summary = await this.#revert_from(
			files ? turn.at_message : undefined,
		);

		if (!this.#disposed) {
			const dropped = this.turns.slice(turn_index);
			report_revert(this.#model, dropped, 'rewind', files, summary);
			this.error = undefined;
			this.messages.splice(turn.at_message);
			this.#shell.rewind(turn.at_message);
			this.#prune();
		}

		return { draft: turn.user_text, images, summary };
	}

	require_idle(doing: string) {
		if (this.phase !== 'idle')
			throw new Error(`Finish the current turn before ${doing}.`);
		this.dismiss_suggestion();
	}

	async #revert_from(at_message?: number): Promise<RevertSummary> {
		const applied = this.messages
			.slice(at_message ?? this.messages.length)
			.flatMap((m) => m.changes ?? [])
			.filter((c) => c.status === 'applied');

		if (!applied.length)
			return { reverted: 0, stale: [], failed: [] };

		const { writer } = this.#options;

		if (!writer) throw new Error('This session cannot write files.');
		const turn = (this.#turn = new AbortController());
		this.phase = 'reverting';

		try {
			return await revert_all(writer, applied, turn.signal);
		} finally {
			this.#settle(turn);
		}
	}

	restore(
		messages: readonly ChatMessage[],
		pins: readonly PinnedWidget[] = [],
	) {
		this.require_idle('changing sessions');
		this.error = undefined;
		this.#stop_widgets();
		const restored = restore_transcript(messages);
		this.tasks.clear();
		this.#task_mail.interrupt();
		this.#shell.rewind(-1);
		this.messages = restored.messages;
		this.#next_widget = restored.next_widget;
		restart_pins(this, pins, this.#records);
	}

	dispose() {
		this.#disposed = true;
		this.#reply_listeners.clear();
		this.#turn?.abort();
		this.#shell.stop(true);
		this.tasks.clear();
		this.#task_mail.interrupt();
		this.dismiss_suggestion();
		this.#stop_widgets();
	}
}
