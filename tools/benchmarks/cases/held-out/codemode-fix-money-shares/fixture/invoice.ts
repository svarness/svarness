function share_cents(total_cents: number, parts: number): number {
	return Math.trunc(total_cents / parts);
}

export function invoice_share(
	total_cents: number,
	invoices: number,
): number {
	return share_cents(total_cents, invoices);
}
