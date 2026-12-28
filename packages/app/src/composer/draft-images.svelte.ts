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

	chips(draft: string) {
		return this.list.filter((a) => draft.includes(a.token));
	}

	restore(images: readonly ImageAttachment[], text = '') {
		const restored = restore_attachments(text, images);
		this.list = restored.attachments;

		return restored.text;
	}

	add(added: Attachment[]) {
		this.list = [...this.list, ...added];
	}

	attach(text: string, cwd: string) {
		return attach_images(text, cwd, this.list.length + 1);
	}

	plain(text: string): Typed {
		return { text, attachments: [] };
	}

	take(typed: Typed) {
		const held = [...this.list, ...typed.attachments];
		this.list = [];

		return { held, ...finalize(typed.text, held) };
	}

	put_back(held: Attachment[]) {
		this.list = held;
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
