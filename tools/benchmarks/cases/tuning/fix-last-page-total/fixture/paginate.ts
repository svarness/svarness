export function page_count(
	total_items: number,
	page_size: number,
): number {
	return Math.floor(total_items / page_size);
}

export function page_items<Item>(
	items: Item[],
	page: number,
	page_size: number,
): Item[] {
	const start = (page - 1) * page_size;

	return items.slice(start, start + page_size);
}

export function page_totals(
	total_items: number,
	page_size: number,
): number[] {
	const totals: number[] = [];

	for (
		let page = 1;
		page <= page_count(total_items, page_size);
		page++
	)
		totals.push(
			Math.min(page_size, total_items - (page - 1) * page_size),
		);

	return totals;
}
