import { doc_phrase_match, doc_search_terms } from '@svarness/domain';
import { markdown_sections } from '@svarness/markdown/sections';
import { DatabaseSync } from 'node:sqlite';

type Guide = {
	page: string;
	title: string;
	description: string;
	body: string;
};

// As in wiki0, index headings separately, stem English words and let BM25
// favour rare terms. A question needn't match every word in one section.
export function search_guides(
	guides: Iterable<Guide>,
	query: string,
) {
	const terms = doc_search_terms(query).filter((term) =>
		/[\p{L}\p{N}!@]/u.test(term),
	);

	if (!terms.length) return '';

	// The bundled guides are small. Index only on search, without writing to
	// the install directory or opening the user's session database.
	using db = new DatabaseSync(':memory:');
	db.exec(`BEGIN; CREATE VIRTUAL TABLE sections USING fts5(
		page, title, heading, description, body, id UNINDEXED,
		tokenize = "porter unicode61 remove_diacritics 2 tokenchars '!@'"
	)`);

	const add = db.prepare(
		'INSERT INTO sections VALUES (?, ?, ?, ?, ?, ?)',
	);

	for (const guide of guides) {
		const sections = markdown_sections(guide.body);

		for (const [i, section] of sections.entries()) {
			if (section.heading && !section.text.includes('\n')) continue;
			add.run(
				guide.page,
				guide.title,
				section.heading,
				i === 0 ? guide.description : '',
				section.heading
					? section.text.slice(section.text.indexOf('\n') + 1).trim()
					: section.text,
				section.id,
			);
		}
	}

	db.exec('COMMIT');
	// A heading or opening paragraph about the task is more helpful than
	// an incidental mention in a table or code sample.
	db.function('phrase_match', (text) => {
		const source = String(text);
		const [lead] = source.split('\n\n', 1);

		if (doc_phrase_match(lead, terms)) return 2;

		return Number(lead !== source && doc_phrase_match(source, terms));
	});

	// Only quoted text goes into MATCH, including literal FTS operators.
	const phrases = terms.map((term) => `"${term}"`);

	const search = db.prepare(`SELECT page, title, heading, id,
		CASE WHEN phrase_match(heading) THEN body
			ELSE snippet(sections, 4, '', '', '…', 32) END AS excerpt
		FROM sections WHERE sections MATCH ?
		ORDER BY lower(heading) = ? DESC,
			phrase_match(heading) DESC, phrase_match(body) DESC,
			bm25(sections, 2, 4, 6, 2, 1), rowid LIMIT 5`);

	const literal = query.toLowerCase().trim();
	const hits = search.all(phrases.join(' OR '), literal);

	return hits
		.map((row) => {
			const page = String(row.page);
			const title = String(row.title);
			const heading = String(row.heading);
			const id = String(row.id);
			const target = id ? `${page}#${id}` : page;

			const label =
				heading && heading !== title
					? `${title} › ${heading}`
					: title;

			const excerpt = String(row.excerpt)
				.replace(/^\|[ |:-]+\|$|^```\w*$/gm, '')
				.replace(/\s+/g, ' ')
				.trim();

			const preview =
				excerpt.length > 220
					? excerpt.slice(0, 220).replace(/\s+\S*$/, '') + '…'
					: excerpt;

			return `${target}  ${label}\n${preview}`;
		})
		.join('\n\n');
}
