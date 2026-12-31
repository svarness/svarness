import { doc_search_terms } from '@svarness/domain';

const highlight_name = 'doc-search';

const found_attribute = 'data-found';

type Span = { readonly start: number; readonly end: number };

export function word_spans(
	text: string,
	words: readonly string[],
): Span[] {
	const lower = text.toLowerCase();

	const found = words.flatMap((word) => {
		const spans: Span[] = [];
		let at = lower.indexOf(word);

		while (word && at >= 0) {
			spans.push({ start: at, end: at + word.length });
			at = lower.indexOf(word, at + word.length);
		}

		return spans;
	});

	const merged: Span[] = [];

	for (const span of found.sort((a, b) => a.start - b.start)) {
		const last = merged.at(-1);

		if (last && span.start <= last.end)
			merged[merged.length - 1] = {
				start: last.start,
				end: Math.max(last.end, span.end),
			};
		else merged.push(span);
	}

	return merged;
}

export function marked_parts(text: string, query: string) {
	const parts: { text: string; found: boolean }[] = [];
	let cursor = 0;

	for (const { start, end } of word_spans(
		text,
		doc_search_terms(query),
	)) {
		if (start > cursor)
			parts.push({ text: text.slice(cursor, start), found: false });
		parts.push({ text: text.slice(start, end), found: true });
		cursor = end;
	}

	if (cursor < text.length)
		parts.push({ text: text.slice(cursor), found: false });

	return parts;
}

const depth_of = (element: Element) =>
	Number(/^H([1-6])$/.exec(element.tagName)?.[1] ?? Infinity);

function section_blocks(heading: Element) {
	const blocks = [heading];
	let next = heading.nextElementSibling;

	while (next && depth_of(next) > depth_of(heading)) {
		blocks.push(next);
		next = next.nextElementSibling;
	}

	return blocks;
}

function word_ranges(root: Element, words: readonly string[]) {
	const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const ranges: Range[] = [];

	for (let node = texts.nextNode(); node; node = texts.nextNode()) {
		for (const { start, end } of word_spans(
			node.textContent ?? '',
			words,
		)) {
			const range = new Range();

			range.setStart(node, start);
			range.setEnd(node, end);
			ranges.push(range);
		}
	}

	return ranges;
}

export function highlight_search(
	article: Element,
	query: string,
	section: string,
) {
	const words = doc_search_terms(query);

	if (words.length === 0) return undefined;
	const heading = section ? document.getElementById(section) : null;

	const blocks =
		heading && article.contains(heading)
			? section_blocks(heading)
			: [];

	for (const block of blocks) block.setAttribute(found_attribute, '');

	if ('highlights' in CSS)
		CSS.highlights.set(
			highlight_name,
			new Highlight(...word_ranges(article, words)),
		);

	return () => {
		for (const block of blocks)
			block.removeAttribute(found_attribute);

		if ('highlights' in CSS) CSS.highlights.delete(highlight_name);
	};
}
