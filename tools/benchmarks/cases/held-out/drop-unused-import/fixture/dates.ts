export function format_date(date: Date): string {
	return date.toISOString().slice(0, 10);
}
