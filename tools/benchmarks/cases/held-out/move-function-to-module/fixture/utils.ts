export function bound(
	value: number,
	min: number,
	max: number,
): number {
	return Math.min(Math.max(value, min), max);
}

export function format_price(cents: number): string {
	return `$${(cents / 100).toFixed(2)}`;
}
