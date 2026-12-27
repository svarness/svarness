/**
 * Splits `total_cents` between `parts` callers, rounding halves away
 * from zero: 250 cents over 4 parts is 63, and -250 over 4 is -63.
 */
export function share(total_cents: number, parts: number): number {
	const sign = total_cents < 0 ? -1 : 1;

	return sign * Math.floor(Math.abs(total_cents) / parts + 0.5);
}
