import {
	default_queue_modes,
	type DeliverySource,
	type ImageAttachment,
	type QueuedItem,
	type QueueKind,
	type QueueMail,
	type QueueModes,
	type TakenItem,
} from '@svarness/domain';
import type { Conversation } from './conversation.svelte.ts';

function delivery_source(mail: QueueMail): DeliverySource {
	return mail !== 'peer' && mail.display
		? { display: mail.display }
		: { prompt: false };
}

export class MessageQueue {
	#draining = false;
	#receipts = new Map<
		number,
		{ consumed: () => void; failed?: () => void }
	>();
	items = $state<QueuedItem[]>([]);
	#modes: () => QueueModes;

	constructor(modes: () => QueueModes = () => default_queue_modes) {
		this.#modes = modes;
	}
	#next = 1;

	add(
		text: string,
		images: readonly ImageAttachment[] = [],
		kind: QueueKind = 'message',
		before?: number,
		mail?: QueueMail,
	): QueuedItem | undefined {
		const commands = mail === 'peer' ? undefined : mail?.commands;
		const trimmed = text.trim();

		if (!trimmed) return undefined;

		const at =
			before === undefined
				? this.items.length
				: Math.max(
						0,
						this.items.findIndex((i) => i.id === before),
					);

		this.items.splice(at, 0, {
			id: this.#next++,
			text: trimmed,
			images: images.map((i) => ({ ...i })),
			kind,
			...(mail && { delivery: delivery_source(mail) }),
			...(commands?.length && {
				commands: commands.map((c) => ({ ...c })),
			}),
		});

		return $state.snapshot(this.items[at]);
	}

	// Removing an item to edit it or read an inbox is not a model delivery.
	on_consumed(id: number, consumed: () => void, failed?: () => void) {
		this.#receipts.set(id, { consumed, failed });
	}

	settled(items: readonly QueuedItem[], consumed: boolean) {
		for (const { id } of items) {
			const receipt = this.#receipts.get(id);

			if (!receipt) continue;
			this.#receipts.delete(id);

			if (consumed) receipt.consumed();
			else receipt.failed?.();
		}
	}

	take(id?: number): TakenItem | undefined {
		const at =
			id === undefined
				? this.items.length - 1
				: this.items.findIndex((i) => i.id === id);

		if (at < 0) return undefined;
		const before = this.items[at + 1]?.id;
		const item = $state.snapshot(this.items.splice(at, 1)[0]);
		this.#receipts.delete(item.id);

		return before === undefined ? item : { ...item, before };
	}

	shift(mode = this.#modes().follow_up): QueuedItem[] {
		const first = this.items[0];

		if (!first) return [];
		let count = 1;

		if (mode === 'all' && first.kind === 'message')
			while (this.items[count]?.kind === 'message') count++;

		return $state.snapshot(this.items.splice(0, count));
	}

	async restore_if_unsent(
		items: QueuedItem[],
		sent: Promise<boolean | undefined>,
	) {
		const result = await sent;

		if (result === false) this.items.unshift(...items);
		else if (result) this.settled(items, true);
	}

	async send_next(
		chat: Pick<Conversation, 'send_batch' | 'run_queued_command'>,
	) {
		const items = this.shift();

		if (!items.length) return;

		if (items[0].kind === 'command') {
			try {
				await chat.run_queued_command?.(items[0].text);
			} catch {}
		} else
			await this.restore_if_unsent(items, chat.send_batch(items));
	}

	async drain(step: () => Promise<boolean>) {
		if (this.#draining) return;
		this.#draining = true;

		try {
			do {
				await new Promise((resolve) => setTimeout(resolve, 0));
			} while (await step());
		} finally {
			this.#draining = false;
		}
	}

	take_steering(): QueuedItem[] {
		const first = this.items.findIndex((i) => i.kind === 'steer');

		if (first < 0) return [];

		const all = this.#modes().steering === 'all';

		const steering = all
			? this.items.filter((i) => i.kind === 'steer')
			: this.items.splice(first, 1);

		if (all)
			this.items = this.items.filter((i) => i.kind !== 'steer');
		this.settled(steering, true);

		return $state.snapshot(steering);
	}

	take_redirect() {
		if (this.items[0]?.kind === 'command') return [];
		this.settle();

		return this.shift('all');
	}

	settle() {
		for (const item of this.items)
			if (item.kind === 'steer') item.kind = 'message';
	}
}
