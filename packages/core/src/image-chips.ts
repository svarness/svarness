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
