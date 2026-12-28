import type { ImageAttachment } from '@svarness/domain';

export const chip_token = (n: number) => `[Image #${n}]`;

export const chip_pattern = /\[Image #(\d+)\]/gu;
export const chip_at_end = /\[Image #\d+\]$/u;

export function replace_chips(
	text: string,
	labels: readonly string[],
) {
	if (!labels.length) return text;

	return text.replace(
		chip_pattern,
		(token, n: string) => labels[Number(n) - 1] ?? token,
	);
}

export function restore_image_chips(
	text: string,
	images: readonly ImageAttachment[],
) {
	if (!images.some((image) => image.omitted)) return { text, images };
	let next = 1;
	const notes: string[] = [];

	const labels = images.map((image, i) => {
		if (!image.omitted) return chip_token(next++);
		const note = '[image omitted: ' + image.name + ']';

		if (!text.includes(chip_token(i + 1))) notes.push(note);

		return note;
	});

	return {
		text: [replace_chips(text, labels), ...notes].join('\n'),
		images: images.filter((image) => !image.omitted),
	};
}

export const chip_label = (index: number, name: string) =>
	`${chip_token(index + 1)} ${name}`;

export type RenumberedChips<T> = { text: string; kept: T[] };

export function renumber_chips<T extends { token: string }>(
	text: string,
	items: readonly T[],
): RenumberedChips<T> {
	const kept = items
		.filter((item) => text.includes(item.token))
		.sort((a, b) => text.indexOf(a.token) - text.indexOf(b.token));

	const renamed = new Map(
		kept.map((item, i) => [item.token, chip_token(i + 1)]),
	);

	return {
		text: text.replace(chip_pattern, (t) => renamed.get(t) ?? t),
		kept,
	};
}
