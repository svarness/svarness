import { scroll_options } from '@svarness/app/scroll-bar';
import type { Theme } from '@svarness/presentation';
import {
	notice_box_id,
	plain_notice,
	type NoticeContent,
} from '@svarness/presentation';
import {
	MouseButton,
	type ScrollBoxRenderable,
} from 'opentui-svelte/core';
import { tick, untrack } from 'svelte';
import { glide, smooth_scroll } from './primitives/smooth-scroll.ts';
import type { TranscriptHistory } from './transcript/history.svelte.ts';
import type { PromptNavigator } from './transcript/navigator.svelte.ts';
import { ui_preferences } from './ui/context.ts';

export class ScrollWatch {
	behind = $state(false);
	#box: ScrollBoxRenderable | undefined;
	#page_target?: number;
	#history?: TranscriptHistory;
	#reduced_motion = ui_preferences().reduced_motion;

	attach(
		box: ScrollBoxRenderable,
		theme: Theme,
		mode: string,
		navigator?: PromptNavigator,
		history?: TranscriptHistory,
	) {
		if (this.#box !== box) {
			this.#box = box;
			smooth_scroll(box, this.#reduced_motion);
		}

		this.#history = history;
		const detach = history?.attach(box);
		const bar = box.verticalScrollBar;

		box.scrollbarOptions = scroll_options(theme, theme.background);
		bar.visible = mode === 'on' ? undefined : false;

		const position = () => {
			this.behind =
				bar.scrollSize - bar.viewportSize - bar.scrollPosition > 0;
			navigator?.update(box);
		};

		const update = () => {
			position();

			if (this.#page_target === undefined) history?.update(box);
		};

		box.onMouseDown = ({ button, target }) => {
			if (button !== MouseButton.LEFT || !target || target === box)
				return;

			if (
				target.screenY + target.height <
				box.viewport.screenY + box.viewport.height
			)
				box.afterLayout(box.anchor(target));
		};

		bar.onChange = update;
		box.content.onSizeChange = update;
		box.viewport.onSizeChange = update;
		untrack(position);

		return () => {
			detach?.();
			navigator?.detach();
		};
	}

	async show_notice(content: NoticeContent) {
		const box = this.#box;

		if (!box) return;

		if (plain_notice(content)) return this.bottom();

		await tick();

		if (box.isDestroyed) return;
		box.scrollAcceleration.reset();
		box.scrollChildIntoView(notice_box_id, { align: 'start' });
	}

	bottom() {
		this.#history?.cancel_jump();
		this.#box?.scrollAcceleration.reset();
		this.#box?.scrollTo(Infinity);
	}

	glide(edge: 'top' | 'bottom') {
		const box = this.#box;

		if (!box) return;
		this.#history?.cancel_jump();

		if (edge === 'top' && this.#history?.start) {
			this.#history.reveal(box, 0, () => glide(box, () => 0));
		} else glide(box, () => (edge === 'top' ? 0 : Infinity));
	}

	key(key: { ctrl: boolean; name: string }) {
		if (key.name === 'pageup' || key.name === 'pagedown') {
			const box = this.#box;

			if (!box) return false;
			this.#history?.cancel_jump();
			// Repeated keys count from the last requested page, not an animation frame.
			const start = this.#page_target ?? box.scrollTop;
			const page = box.viewport.height;

			const target =
				key.name === 'pageup' ? start - page : start + page;

			box.scrollAcceleration.reset();
			this.#page_target = Math.max(
				0,
				Math.min(box.scrollHeight - page, target),
			);
			glide(
				box,
				() => target,
				() => {
					this.#page_target = undefined;
					this.#history?.update(box);
				},
			);
		} else if (key.ctrl && key.name === 'end') this.glide('bottom');
		else if (key.ctrl && key.name === 'home') this.glide('top');
		else return false;

		return true;
	}
}
