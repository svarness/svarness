function share_cents(total_cents: number, parts: number): number {
	return Math.floor(total_cents / parts);
}

export function parcel_share(
	total_cents: number,
	parcels: number,
): number {
	return share_cents(total_cents, parcels);
}
