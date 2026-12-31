import { split_list_row } from '@svarness/directives';
import type { NoticeLine } from '@svarness/presentation';
import { getContext, setContext } from 'svelte';
import { text_width } from '../primitives/index.ts';

export const bar_cells = 20;
const column = Symbol('notice-bar-column');

export function notice_column(
	lines: NoticeLine[],
	room: number,
	measure: (text: string) => number,
) {
	let labels = 0;
	let values = 4;

	for (const line of lines) {
		if (Array.isArray(line)) continue;
		const { directive, args, body } = line;

		if (directive === 'progress')
			labels = Math.max(labels, measure(String(args.label ?? '')));

		if (
			directive !== 'chart' ||
			args.type === 'sparkline' ||
			!Array.isArray(body)
		)
			continue;

		for (const row of body) {
			const [label, value] = split_list_row(row);
			labels = Math.max(labels, measure(label.trim()));
			values = Math.max(values, measure(value.trim()));
		}
	}

	return Math.min(
		labels + 1,
		Math.max(0, room - bar_cells - values - 1),
	);
}

export const set_bar_column = (read: () => number) =>
	setContext(column, read);

export function bar_label() {
	const shared = getContext<(() => number) | undefined>(column);

	return (label: string, fallback?: number) => {
		const start = shared?.() ?? fallback;

		if (start === undefined) return label ? label + '  ' : '';
		const gap = start - text_width(label);

		if (shared && gap <= 0 && label)
			return label + '\n' + ' '.repeat(start);

		return label + ' '.repeat(Math.max(label ? 1 : 0, gap));
	};
}
