import type { ImageAttachment } from '@svarness/domain';
import {
	attach_images,
	finalize,
	restore_attachments,
	type Attachment,
} from './attachments.ts';

export type Typed = Awaited<ReturnType<typeof attach_images>>;

export class DraftImages {
	list = $state.raw<Attachment[]>([]);
	#next = 1;

	chips(draft: string) {
		return this.list.filter((a) => draft.includes(a.token));
	}

	restore(images: readonly ImageAttachment[]) {
		this.list = restore_attachments(images);
		this.#next = images.length + 1;
	}

	add(added: Attachment[]) {
		this.list = [...this.list, ...added];
		this.#next += added.length;
	}

	attach(text: string, cwd: string) {
		return attach_images(text, cwd, this.#next);
	}

	plain(text: string): Typed {
		return { text, attachments: [] };
	}

	take(typed: Typed) {
		const held = [...this.list, ...typed.attachments];
		this.list = [];
		this.#next = 1;

		return { held, ...finalize(typed.text, held) };
	}

	put_back(held: Attachment[]) {
		this.list = held;
		this.#next = held.length + 1;
	}
}

export class RequeuePlace {
	#back: { before?: number } | undefined;

	set(item: { before?: number } | undefined) {
		this.#back = item && { before: item.before };
	}

	get pending() {
		return !!this.#back;
	}

	take() {
		const before = this.#back?.before;
		this.#back = undefined;

		return before;
	}
}
