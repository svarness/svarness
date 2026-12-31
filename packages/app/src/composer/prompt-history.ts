import type { ChatMessage } from '@svarness/domain';
import { prompt_texts } from '@svarness/domain';

export type HistoryInput = {
	plainText: string;
	readonly visualCursor: { visualRow: number };
	readonly scrollY: number;
	readonly virtualLineCount: number;
};

type Recall = {
	text: string;
	caret: number;
	index: number | undefined;
};

export class PromptHistory {
	readonly #entries: () => readonly string[];
	readonly #deduplicate: boolean;
	#draft?: Recall;
	#shown?: Recall;

	constructor(
		entries: () => readonly string[],
		{ deduplicate = true } = {},
	) {
		this.#entries = entries;
		this.#deduplicate = deduplicate;
	}

	get browsing() {
		return !!this.#shown;
	}

	edited(text: string) {
		if (this.#shown && this.#shown.text !== text) this.reset();
	}

	recall(
		direction: 'up' | 'down',
		input: HistoryInput,
		caret: number,
	): Recall | undefined {
		const text = input.plainText;
		this.edited(text);
		const row = input.scrollY + input.visualCursor.visualRow;
		const up = direction === 'up';

		if (up ? row > 0 : row < input.virtualLineCount - 1) return;

		if (!up && !this.browsing) return;

		const entries = this.#entries();
		const list: Recall[] = [];

		// Scan newest first so a run of duplicates retains the latest source index.
		for (let index = entries.length - 1; index >= 0; index--) {
			const entry = entries[index];

			if (
				!entry.trim() ||
				(this.#deduplicate && entry === list.at(-1)?.text)
			)
				continue;
			list.push({ text: entry, caret: entry.length, index });
		}

		const current = list.findIndex(
			(item) => item.index === this.#shown?.index,
		);

		const next = list[current + (up ? 1 : -1)];

		if (!next) {
			if (up) return;
			const draft = this.#draft;
			this.reset();

			return draft;
		}

		this.#draft ??= { text, caret, index: undefined };
		this.#shown = next;

		return next;
	}

	reset() {
		this.#draft = this.#shown = undefined;
	}
}

export function searchable_prompts(entries: readonly string[]) {
	return [...new Set(entries.toReversed())];
}

export function session_prompts(
	messages: readonly ChatMessage[],
	earlier?: () => readonly string[],
) {
	return [
		...(earlier?.() ?? []),
		...messages.flatMap((m) =>
			m.role === 'user' ? prompt_texts(m.text, m.delivery) : [],
		),
	];
}
