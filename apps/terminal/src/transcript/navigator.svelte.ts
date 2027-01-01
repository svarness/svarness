import type { Conversation } from '@svarness/core';
import type {
	Renderable,
	ScrollBoxRenderable,
} from 'opentui-svelte/core';
import { glide } from '../primitives/smooth-scroll.ts';
import { prompt_id } from '../ui/context.ts';
import type { TranscriptHistory } from './history.svelte.ts';
import { navigator_turns } from './navigator-turns.ts';

const following = (box: ScrollBoxRenderable) =>
	box.scrollTop + box.viewport.height >= box.scrollHeight;

type Motion =
	| { name: 'still' | 'gliding' }
	| { name: 'anchored'; release: () => void };

export class PromptNavigator {
	readonly chat: Conversation;
	readonly turns = $derived.by(() =>
		navigator_turns(this.chat.display_messages),
	);
	readonly live = $derived.by(
		() =>
			this.chat.phase === 'replying' ||
			this.chat.phase === 'checking',
	);
	#seen = $state<string>();
	readonly unread = $derived(
		this.#seen !== undefined && this.#seen !== this.#progress(),
	);
	current = $state(0);
	height = $state(0);
	width = $state(0);
	#box?: ScrollBoxRenderable;
	#origin?: { node?: Renderable; offset: number };
	#motion: Motion = { name: 'still' };

	#history?: TranscriptHistory;

	constructor(chat: Conversation, history?: TranscriptHistory) {
		this.chat = chat;
		this.#history = history;
	}

	detach() {
		if (this.#motion.name !== 'anchored') return;
		this.#motion.release();
		this.#motion = { name: 'still' };
	}

	#progress() {
		const messages = this.chat.display_messages;
		const last = messages.at(-1);

		return [
			messages.length,
			last?.text.length,
			last?.reads?.length,
			last?.changes?.length,
			last?.commands?.length,
			last?.telemetry?.tools.length,
		].join(':');
	}

	#prompt(index: number) {
		const turn = this.turns[index];

		return turn && this.#box?.getRenderable(prompt_id(turn.index));
	}

	// Read the actual prompt frames: wrapped text and folded tools change their offsets.
	update(box: ScrollBoxRenderable) {
		this.#box = box;
		const { viewport } = box;
		this.width = viewport.width;
		this.height =
			box.scrollHeight > viewport.height ? viewport.height : 0;
		const last = this.turns.length - 1;

		if (following(box)) {
			this.#seen = undefined;
			this.current = Math.max(0, last);

			return;
		}

		this.#seen ??= this.#progress();

		// The turns passed on the way are not the one that was picked.
		if (this.#motion.name === 'gliding') return;

		let lo = 0;
		let hi = last;

		while (lo < hi) {
			const mid = Math.ceil((lo + hi) / 2);
			const prompt = this.#prompt(mid);

			if (!prompt || prompt.screenY <= viewport.screenY) lo = mid;
			else hi = mid - 1;
		}

		this.current = lo;
	}

	#bookmark(box: ScrollBoxRenderable) {
		if (following(box)) return { offset: Infinity };
		const node = this.#prompt(this.current);

		return {
			node,
			offset: node
				? box.viewport.screenY - node.screenY
				: box.scrollTop,
		};
	}

	jump(index: number) {
		const box = this.#box;
		const prompt = this.#prompt(index);

		if (!box) return;
		this.#history?.cancel_jump();

		if (!prompt) {
			const turn = this.turns[index];

			if (!turn || !this.#history) return;

			if (turn.index >= this.#history.start && !this.#history.loading)
				return;
			this.#origin ??= this.#bookmark(box);
			this.current = index;
			this.#history.reveal(box, turn.index, () => this.jump(index));

			return;
		}

		this.#origin ??= this.#bookmark(box);
		this.#glide(
			box,
			() => box.scrollTop + prompt.screenY - box.viewport.screenY,
			() => {
				box.scrollChildIntoView(prompt, { align: 'start' });

				if (!following(box))
					this.#motion = {
						name: 'anchored',
						release: box.anchor(prompt),
					};
				this.current = index;
			},
		);
		this.current = index;
	}

	#back() {
		const box = this.#box;
		const origin = this.#origin;

		if (!box || !origin) return;
		this.#history?.cancel_jump();
		this.#origin = undefined;
		const { node, offset } = origin;

		if (node?.isDestroyed) return this.detach();
		this.#glide(
			box,
			() =>
				node
					? box.scrollTop +
						node.screenY -
						box.viewport.screenY +
						offset
					: offset,
			() => this.update(box),
		);
	}

	#glide(
		box: ScrollBoxRenderable,
		position: () => number,
		landed: () => void,
	) {
		this.detach();
		box.scrollAcceleration.reset();
		this.#motion = { name: 'gliding' };
		glide(box, position, (done) => {
			this.#motion = { name: 'still' };

			if (done) landed();
			else this.update(box);
		});
	}

	key(key: {
		name: string;
		meta: boolean;
		shift: boolean;
		ctrl: boolean;
	}) {
		if (!key.meta || key.shift || key.ctrl) return false;

		if (key.name === 'j' && this.#origin) this.#back();
		else if (
			this.height &&
			(key.name === 'up' || key.name === 'down')
		)
			this.jump(this.current + (key.name === 'up' ? -1 : 1));
		else return false;

		return true;
	}
}
