import { share } from './money.ts';

export function cart_share(
	total_cents: number,
	carts: number,
): number {
	return share(total_cents, carts);
}
