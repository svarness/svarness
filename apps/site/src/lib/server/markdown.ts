import { doc_path, with_absolute_links } from '#lib/docs/links.ts';
import { absolute_url } from '#lib/site.ts';
import { parse_doc } from '@svarness/domain';
import { doc_source, find_doc, published_slugs } from './docs.ts';

export function strip_front_matter(source: string) {
	return parse_doc(source).body.trim();
}

export function doc_markdown(slug: string) {
	const doc = find_doc(slug);
	const source = doc_source(slug);

	if (!doc || source === undefined) return undefined;

	return [
		`# ${doc.title}`,
		'',
		`> ${doc.description}`,
		'',
		`Source: ${absolute_url(doc_path(slug))}`,
		'',
		with_absolute_links(
			strip_front_matter(source),
			slug,
			published_slugs,
		).replace(/^# .*(?:\r?\n)+/, ''),
		'',
	].join('\n');
}

export const markdown_headers = {
	'content-type': 'text/markdown; charset=utf-8',
} as const;
