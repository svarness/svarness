import { Buffer } from 'node:buffer';
import { marker_pattern, type RedactionSpan } from './patterns.ts';

export const min_known_length = 8;

export function known_value_forms(
	values: readonly string[],
): string[] {
	const forms = new Set<string>();

	for (const value of values) {
		if (value.length < min_known_length) continue;
		forms.add(value);
		forms.add(JSON.stringify(value).slice(1, -1));
		forms.add(Buffer.from(value).toString('base64'));
		forms.add(Buffer.from(value).toString('base64url'));

		try {
			forms.add(encodeURIComponent(value));
		} catch {}
	}

	return [...forms].sort((left, right) => right.length - left.length);
}

export function find_known_value_spans(
	text: string,
	values: readonly string[],
): RedactionSpan[] {
	const forms = known_value_forms(values);

	if (!forms.length) return [];

	const ends = new Map<number, number>();

	for (const form of forms)
		for (
			let start = text.indexOf(form);
			start !== -1;
			start = text.indexOf(form, start + 1)
		)
			if (!ends.has(start)) ends.set(start, start + form.length);

	if (!ends.size) return [];

	const markers = [...text.matchAll(marker_pattern)].map((match) => ({
		start: match.index,
		end: match.index + match[0].length,
	}));

	const spans: RedactionSpan[] = [];

	for (const [start, end] of [...ends].sort(([a], [b]) => a - b)) {
		if (markers.some((m) => m.start <= start && end <= m.end))
			continue;
		const span = { start, end, label: 'Known Secret' };

		for (const m of markers) {
			if (m.end <= start || m.start >= end) continue;
			span.start = Math.min(span.start, m.start);
			span.end = Math.max(span.end, m.end);
		}

		spans.push(span);
	}

	return spans;
}
