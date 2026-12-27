import {
	find_authorization_spans,
	find_field_spans,
} from './fields.ts';
import { find_known_value_spans } from './known-values.ts';
import {
	find_pattern_spans,
	marker_pattern,
	redaction_marker,
	type RedactionSpan,
} from './patterns.ts';
import { find_private_key_spans } from './private-key.ts';

export { known_value_forms } from './known-values.ts';

function merge_spans(
	spans: readonly RedactionSpan[],
): RedactionSpan[] {
	const sorted = [...spans].sort(
		(left, right) => left.start - right.start || right.end - left.end,
	);

	const merged: RedactionSpan[] = [];

	for (const span of sorted) {
		const previous = merged.at(-1);

		if (previous && span.start < previous.end)
			previous.end = Math.max(previous.end, span.end);
		else merged.push({ ...span });
	}

	return merged;
}

export type Redacted = { text: string; count: number };

// Opaque provider data can resemble a token by chance. Check for actual
// configured secrets and markers left by a previous save, not token shapes.
export function keep_opaque(
	value: string,
	known_values: readonly string[] = [],
) {
	if (
		value.search(marker_pattern) !== -1 ||
		find_known_value_spans(value, known_values).length
	)
		return undefined;

	return value;
}

export function redact_text(
	text: string,
	known_values: readonly string[] = [],
): Redacted {
	const spans = merge_spans([
		...find_known_value_spans(text, known_values),
		...find_private_key_spans(text),
		...find_field_spans(text),
		...find_authorization_spans(text),
		...find_pattern_spans(text),
	]);

	const parts: string[] = [];
	let start = 0;

	for (const span of spans) {
		parts.push(
			text.slice(start, span.start),
			redaction_marker(span.label),
		);
		start = span.end;
	}

	parts.push(text.slice(start));

	return { text: parts.join(''), count: spans.length };
}
