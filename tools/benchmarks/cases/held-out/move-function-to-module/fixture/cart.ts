import { bound, format_price } from './utils.ts';

export function cart_label(
	count: number,
	total_cents: number,
): string {
	return `${bound(count, 0, 99)} items, ${format_price(total_cents)}`;
}
