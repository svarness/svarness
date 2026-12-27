import { format_date } from './dates.ts';

export type Sale = { name: string; amount: number; date: Date };

export function sale_line(sale: Sale): string {
	return `${sale.name} on ${format_date(sale.date)}`;
}
