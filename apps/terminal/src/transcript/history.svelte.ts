import { composer_command, type Conversation } from '@svarness/core';
import type { ScrollBoxRenderable } from 'opentui-svelte/core';
import { tick, untrack } from 'svelte';
import { prompt_id } from '../ui/context.ts';

// Only the leading edge moves. Existing Svelte rows keep their local state.
export class TranscriptHistory {
	start = $state(0);
	#chat: Conversation;
	#pending = false;
	#active = false;
	#jump?: () => void;

	constructor(chat: Conversation) {
		this.#chat = chat;
		this.start = untrack(() =>
			this.#earlier(chat.display_messages.length, 4),
		);
	}

	#earlier(end: number, turns: number) {
		const messages = this.#chat.display_messages;

		for (let i = end - 1; i > 0; i--) {
			const m = messages[i];

			if (m.role === 'user' && !composer_command(m) && --turns === 0)
				return i;
		}

		return 0;
	}

	attach(box: ScrollBoxRenderable) {
		this.#active = true;
		box.afterLayout(() => this.update(box));

		return () => {
			this.#active = false;
			this.cancel_jump();
		};
	}

	get loading() {
		return this.#pending;
	}

	cancel_jump() {
		this.#jump = undefined;
	}

	// Fill short screens and keep a viewport above the reader for wheel/page input.
	update(box: ScrollBoxRenderable) {
		if (
			!this.#active ||
			this.#pending ||
			!this.start ||
			!box.viewport.height ||
			box.isDestroyed
		)
			return;

		if (box.scrollTop > box.viewport.height) return;
		this.reveal(box, this.#earlier(this.start, 2));
	}

	reveal(
		box: ScrollBoxRenderable,
		index: number,
		ready?: () => void,
	) {
		if (!this.#active || box.isDestroyed) return;

		if (this.#pending) {
			this.start = Math.min(index, this.start);
			this.#jump = ready;

			return;
		}

		if (index >= this.start) return ready?.();
		this.#jump = ready;
		const first = box.getRenderable(prompt_id(this.start));

		const at_end =
			box.scrollTop + box.viewport.height >= box.scrollHeight;

		const release = first && !at_end ? box.anchor(first) : undefined;
		this.#pending = true;
		this.start = Math.min(index, this.start);
		void tick().then(() => {
			if (box.isDestroyed) return;
			box.afterLayout(() => {
				release?.();
				this.#pending = false;

				if (!this.#active) return;
				const jump = this.#jump;
				this.#jump = undefined;
				jump?.();
				this.update(box);
			});
		});
	}
}
