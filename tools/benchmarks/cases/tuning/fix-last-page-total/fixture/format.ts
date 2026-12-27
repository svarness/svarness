export function format_range(
	page: number,
	page_size: number,
	total_items: number,
): string {
	const first = (page - 1) * page_size + 1;
	const last = Math.min(page * page_size, total_items);

	return `${first}-${last} of ${total_items}`;
}
