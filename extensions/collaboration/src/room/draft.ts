type Recipient = { start: number; alias: string };

export type Draft = { value: string; recipient?: Recipient };

export function* member_tokens(text: string) {
	// Skip code and consume quoted paths whole, including spaces and @ signs.
	for (const match of text.matchAll(
		/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`?|(?:^|\s)@("(?:\\.|[^"\\\n])*"?|[^\s"`]*)/gu,
	)) {
		const raw = match[1];

		if (raw === undefined || raw.startsWith('"')) continue;
		const end = match.index + match[0].length;
		yield { start: end - raw.length - 1, end, raw };
	}
}

export function member_query(text: string, caret: number) {
	for (const { start, end } of member_tokens(text)) {
		if (caret <= start) return;

		if (caret <= end)
			return {
				start,
				end,
				prefix: text.slice(start + 1, caret).toLowerCase(),
			};
	}
}

function updated_recipient(
	{ value, recipient }: Draft,
	next: string,
) {
	if (!recipient) return;
	// Keep the selected occurrence, never a duplicate pasted after it.
	let { start } = recipient;
	const end = start + 1 + recipient.alias.length;

	if (!next.startsWith(value.slice(0, end))) {
		const tail = value.slice(start);

		if (!next.endsWith(tail) || value.startsWith(next)) return;
		start = next.length - tail.length;
	}

	const token = member_query(next, start + 1);

	if (
		token?.start === start &&
		next.slice(start, token.end) === '@' + recipient.alias
	)
		return { start, alias: recipient.alias };
}

export function post_body(
	value: string,
	{ start, alias }: Recipient,
) {
	const head = value.slice(0, start);
	const tail = value.slice(start + 1 + alias.length);

	return (
		head +
		(head.endsWith(' ') && tail.startsWith(' ')
			? tail.slice(1)
			: tail)
	).trim();
}

// History entries with identical text can have different recipients.
export class RoomDrafts {
	current: Draft = { value: '' };
	readonly history: Draft[] = [];
	before_recall?: Draft;

	edit(value: string, recipient?: Recipient) {
		if (!recipient && value === this.current.value) return;
		this.before_recall = undefined;
		this.current = {
			value,
			recipient: recipient ?? updated_recipient(this.current, value),
		};
	}

	recall(index: number | undefined) {
		if (index === undefined) {
			this.current = this.before_recall ?? this.current;
			this.before_recall = undefined;
		} else {
			this.before_recall ??= this.current;
			this.current = this.history[index];
		}
	}
}
