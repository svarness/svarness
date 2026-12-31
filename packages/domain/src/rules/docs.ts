// Like wiki0, drop conversational words when there are more specific terms.
// Preserve identifiers such as /talk, --demo, api.register_tool and @svarness/lsp.
const filler = new Set(
	(
		'a about am an and are as at be by can could did do does for from ' +
		'has have how i if in into is it me my of on or our please should ' +
		'that the their this to us was we what when where which who why will ' +
		'with would you your'
	).split(' '),
);

function content_words(text: string) {
	const words =
		text
			.toLowerCase()
			.match(/[\p{L}\p{M}\p{N}_@./-]+|(?<![\p{L}\p{N}!])!+/gu) ?? [];

	const terms = words
		.map((word) => word.replace(/\.+$/, ''))
		.filter(Boolean);

	const content = terms.filter((word) => !filler.has(word));

	return content.length ? content : terms;
}

export function doc_search_terms(query: string) {
	return [...new Set(content_words(query))];
}

// "Change my model" and "change your model" are the same task.
export function doc_phrase_match(
	text: string,
	terms: readonly string[],
) {
	if (terms.length === 1)
		return text.toLowerCase().includes(terms[0]);

	return (' ' + content_words(text).join(' ') + ' ').includes(
		' ' + terms.join(' ') + ' ',
	);
}

export function published_description(value: string | undefined) {
	return value?.trim() || undefined;
}

function doc_field(value: string | undefined) {
	return value
		?.trim()
		.replace(/^(['"])(.*)\1$/, '$2')
		.trim();
}

// Repository docs use single-line fields and indented continuations.
export function parse_doc(source: string) {
	const match = /^---(?=\r?\n)([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(
		source,
	);

	const fields: Record<string, string> = {};
	let key = '';

	for (const line of match?.[1].split(/\r?\n/) ?? []) {
		const at = line.indexOf(':');

		if (/^\s/.test(line) && key) fields[key] += ' ' + line.trim();
		else if (at > 0) {
			key = line.slice(0, at).trim();
			fields[key] = line.slice(at + 1).trim();
		}
	}

	return {
		title: doc_field(fields.title),
		description: published_description(doc_field(fields.description)),
		body: match ? source.slice(match[0].length) : source,
	};
}
