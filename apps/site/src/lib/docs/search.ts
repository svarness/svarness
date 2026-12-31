import { doc_phrase_match, doc_search_terms } from '@svarness/domain';
import { doc_path, find_parameter } from './links.ts';
import type { DocLink } from './types.ts';

export type DocSection = DocLink & {
	readonly id: string;
	readonly heading: string;
	readonly text: string;
};

export type DocHit = {
	readonly section: DocSection;
	readonly excerpt: string;
};

const excerpt_length = 180;

const weights = {
	exact: 10,
	phrase: 6,
	heading: 6,
	title: 5,
	description: 3,
} as const;

const most_in_text = 3;

function count(text: string, word: string) {
	let found = 0;
	let at = text.indexOf(word);

	while (at >= 0 && found < most_in_text) {
		found += 1;
		at = text.indexOf(word, at + word.length);
	}

	return found;
}

function score(section: DocSection, words: readonly string[]) {
	const name = section.title.toLowerCase();
	const heading = section.heading.toLowerCase();
	const text = section.text.toLowerCase();
	const description = section.description.toLowerCase();
	let total = 0;
	let matched = 0;

	for (const word of words) {
		const described = description.includes(word);

		const in_title =
			name.includes(word) || section.slug.includes(word);

		const label = heading.includes(word)
			? weights.heading
			: in_title
				? weights.title
				: 0;

		const points = label + count(text, word);

		if (!points && (heading || !described)) continue;
		matched += 1;
		total += points + (described ? weights.description : 0);
	}

	const complete = matched === words.length;

	if (complete) {
		const phrase = words.join(' ');
		const label = heading || name;

		if (
			doc_search_terms(label).join(' ') === phrase ||
			(!heading && section.slug === phrase)
		)
			total += weights.exact;
		else if (
			words.length > 1 &&
			(doc_phrase_match(label, words) ||
				doc_phrase_match(text, words))
		)
			total += weights.phrase;
	}

	// Weigh incomplete hits by the fraction of the question they answer.
	return { complete, points: total * (matched / words.length) };
}

function excerpt(section: DocSection, words: readonly string[]) {
	const text = section.text.replace(/\s+/g, ' ');
	const lower = text.toLowerCase();

	const found = words.flatMap((word) => {
		const at = lower.indexOf(word);

		return at < 0 ? [] : [at];
	});

	if (!found.length && !section.id) return section.description;

	const start = Math.max(0, Math.min(...found, text.length) - 30);
	const from = found.length > 0 ? start : 0;
	const part = text.slice(from, from + excerpt_length);

	return [
		from > 0 ? '…' : '',
		part,
		from + excerpt_length < text.length ? '…' : '',
	].join('');
}

export function search_docs(
	sections: readonly DocSection[],
	query: string,
	limit: number,
): DocHit[] {
	const words = doc_search_terms(query);

	if (words.length === 0) return [];

	type Ranked = { section: DocSection; points: number };

	const matches = new Map<string, Ranked>();
	const partial = new Map<string, Ranked>();

	for (const section of sections) {
		const { complete, points } = score(section, words);
		const best = complete ? matches : partial;
		const kept = best.get(section.slug)?.points ?? 0;

		if (points > kept) best.set(section.slug, { section, points });
	}

	const best = matches.size ? matches : partial;

	return [...best.values()]
		.sort((a, b) => b.points - a.points)
		.slice(0, limit)
		.map(({ section }) => ({
			section,
			excerpt: excerpt(section, words),
		}));
}

export function section_href(
	{ slug, id }: Pick<DocSection, 'slug' | 'id'>,
	query = '',
) {
	const find = query.trim()
		? `?${find_parameter}=${encodeURIComponent(query.trim())}`
		: '';

	return `${doc_path(slug)}${find}${id && `#${id}`}`;
}
