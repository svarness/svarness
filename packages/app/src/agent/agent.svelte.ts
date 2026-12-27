import {
	Conversation,
	enqueue_mail,
	error_text,
	report_text,
	transcript_text,
	type ConversationOptions,
} from '@svarness/core';
import type {
	AgentStatus,
	Mail,
	MessageDisplay,
} from '@svarness/domain';
import type {
	ChildConversation,
	ChildSpec,
	ExtensionDelivery as OnDelivery,
} from '@svarness/domain/harness-api';
import { extension_parts } from '../extensions/reply.ts';

const conversations = new WeakMap<ChildConversation, Conversation>();

export const agent_chat = (child: ChildConversation) =>
	conversations.get(child);

const finished = new Set<AgentStatus>(['done', 'failed', 'stopped']);

export class Child implements ChildConversation {
	readonly name: string;
	readonly task: string;
	readonly model?: string;
	readonly thinking?: string;
	readonly call?: string;
	readonly #conversation: Conversation;
	readonly #on_turn_end?: (child: ChildConversation) => void;
	error = $state<string>();
	#state = $state<AgentStatus>('queued');
	#stop_requested = $state(false);
	#turn?: Promise<void>;
	#closing = false;
	#drain?: () => Promise<void>;
	#closed = Promise.withResolvers<void>();

	constructor(
		spec: ChildSpec,
		options: ConversationOptions,
		on_turn_end?: (child: ChildConversation) => void,
	) {
		this.#on_turn_end = on_turn_end;
		this.name = spec.name;
		this.task = spec.task;
		this.model = spec.model;
		this.thinking = spec.thinking;
		this.call = spec.call;
		this.#conversation = new Conversation(options);
		conversations.set(this, this.#conversation);
		this.#conversation.queue_paused = () => true;
		this.#conversation.queue.add(spec.task);
	}

	bind_children(drain: () => Promise<void>) {
		this.#drain = drain;
	}

	get closed() {
		return this.#closed.promise;
	}

	get status(): AgentStatus {
		// The nested scope's queue can wake an idle conversation.
		if (
			this.#state === 'idle' &&
			this.#conversation.queue.items.length
		)
			return 'queued';

		return this.#state;
	}

	get tool() {
		return this.#state === 'running'
			? this.#conversation.activity?.name
			: undefined;
	}

	get active() {
		return this.#state === 'running';
	}

	get finished() {
		return finished.has(this.#state);
	}

	get transcript() {
		return this.#conversation.messages.map((message) => ({
			role: message.role,
			text:
				message.role === 'user'
					? message.text
					: transcript_text(message),
			...extension_parts(message, this.#conversation.redact),
		}));
	}

	get report() {
		const reply = this.#conversation.messages.findLast(
			(m) => m.role === 'assistant',
		);

		return {
			text: reply ? report_text(reply) : '',
			...(reply &&
				extension_parts(
					{ ...reply, commands: undefined },
					this.#conversation.redact,
				)),
			changes: reply?.changes?.length,
			commands: reply?.commands?.map((command) => ({ ...command })),
		};
	}

	get accepts_messages() {
		return !this.#stop_requested && !this.finished;
	}

	deliver(
		text: string,
		mail?: Mail,
		on_delivery?: OnDelivery,
		display?: MessageDisplay,
	) {
		if (!this.accepts_messages) return false;

		enqueue_mail(
			this.#conversation,
			text,
			mail,
			on_delivery,
			display,
		);

		return true;
	}

	run() {
		if (this.status !== 'queued') return Promise.resolve();
		this.#turn = this.#run();

		return this.#turn.then(() => {
			if (this.finished) this.#close();
			this.#on_turn_end?.(this);
		});
	}

	async #run() {
		this.#state = 'running';
		this.error = undefined;

		try {
			const batch = this.#conversation.queue.shift('all');
			const sent = await this.#conversation.send_batch(batch);
			this.#conversation.queue.settled(batch, sent === true);
		} catch (error) {
			this.#conversation.error ??= error_text(error);
		}

		if (this.#state !== 'running') return;

		if (this.#stop_requested) this.#state = 'stopped';
		else if (this.#conversation.error) {
			this.error = this.#conversation.error;
			this.#state = 'failed';
		} else this.#state = 'idle';
	}

	stop() {
		if (this.finished) return;
		this.#stop_requested = true;

		if (this.active) this.#conversation.stop();
		else this.#state = 'stopped';

		this.#close();
	}

	finish() {
		if (this.finished) return;
		this.#state = 'done';
		this.#conversation.dispose();
		this.#close();
	}

	dispose() {
		if (!this.finished) this.#state = 'stopped';
		this.#conversation.dispose();
		this.#close();
	}

	#close() {
		if (this.#closing) return;
		this.#closing = true;
		const { queue } = this.#conversation;
		queue.settled(queue.items, false);
		void this.#release().finally(this.#closed.resolve);
	}

	async #release() {
		try {
			await this.#drain?.();
		} catch (error) {
			this.error ??= error_text(error);
		}

		await this.#turn;
	}
}
