import type { TextEdit } from '../index.ts';

function lf(text: string) {
	return text.replace(/\r\n?/g, '\n');
}

function fold(text: string) {
	return text
		.normalize('NFKC')
		.replace(/[\u2018-\u201b]/g, "'")
		.replace(/[\u201c-\u201f]/g, '"')
		.replace(/[\u2010-\u2015\u2212]/g, '-');
}

function fuzzy(text: string) {
	return fold(text).replace(/[^\n]+/g, (line) => line.trimEnd());
}

function occurrences(text: string, needle: string) {
	if (!needle) return 0;
	let count = 0;
	let at = text.indexOf(needle);

	while (at !== -1) {
		count++;
		at = text.indexOf(needle, at + 1);
	}

	return count;
}

// Map only the two match boundaries. A grapheme can expand (ﬁ → fi),
// so offsets in the normalized text aren't offsets in the file.
function fuzzy_range(source: string, from: number, to: number) {
	const segments = new Intl.Segmenter();
	let offset = 0;
	let start = -1;

	for (const line of source.matchAll(/[^\n]+|\n/g)) {
		const text = line[0] === '\n' ? '\n' : line[0].trimEnd();
		const end = offset + fold(text).length;

		if (from >= end || (offset > from && to > end)) {
			offset = end;
			continue;
		}

		for (const { segment, index } of segments.segment(text)) {
			if (offset === from) start = line.index + index;
			offset += fold(segment).length;

			if (offset === to && start >= 0)
				return { start, end: line.index + index + segment.length };
		}
	}
}

type Replacement = {
	start: number;
	end: number;
	index: number;
	text: string;
};

type EditResult =
	| { text: string; error?: undefined }
	| { error: string; text?: undefined };

export function apply_edits(
	before: string,
	edits: readonly TextEdit[],
	path: string,
): EditResult {
	const source = lf(before);
	const normalized = fuzzy(source);
	const matches: Replacement[] = [];

	for (const [index, edit] of edits.entries()) {
		const field =
			edits.length === 1 ? 'old_text' : `edits[${index}].old_text`;

		const old = lf(edit.old_text);
		const folded = fuzzy(old);
		const exact = occurrences(source, old);
		const count = Math.max(exact, occurrences(normalized, folded));

		if (count > 1)
			return {
				error: `${field} matches ${count} places in ${path}; include more surrounding text.`,
			};

		const start = exact
			? source.indexOf(old)
			: normalized.indexOf(folded);

		const range = exact
			? { start, end: start + old.length }
			: count && fuzzy_range(source, start, start + folded.length);

		if (!range)
			return {
				error: `${field} was not found in ${path}. Read the file and copy the text exactly.`,
			};
		matches.push({ ...range, index, text: lf(edit.new_text) });
	}

	matches.sort((a, b) => a.start - b.start);
	const parts: string[] = [];
	let cursor = 0;
	let extra = 0;
	let next = before.indexOf('\r\n');

	// Each CRLF preceding an LF offset adds one byte in the original.
	function original(at: number) {
		while (next !== -1 && next < at + extra) {
			extra++;
			next = before.indexOf('\r\n', next + 2);
		}

		return at + extra;
	}

	for (const [i, match] of matches.entries()) {
		const previous = matches[i - 1];

		if (previous && previous.end > match.start)
			return {
				error: `edits[${previous.index}] and edits[${match.index}] overlap in ${path}. Merge them into one edit.`,
			};

		if (source.slice(match.start, match.end) === match.text) continue;
		const start = original(match.start);
		let newline = before.indexOf('\n', start);

		if (newline === -1) newline = before.lastIndexOf('\n', start);
		const ending = before[newline - 1] === '\r' ? '\r\n' : '\n';
		parts.push(
			before.slice(cursor, start),
			match.text.replaceAll('\n', ending),
		);
		cursor = original(match.end);
	}

	parts.push(before.slice(cursor));

	return { text: parts.join('') };
}
