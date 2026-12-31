import { site } from '#lib/site.ts';
import { parse_doc } from '@svarness/domain';

export const docs_folder = 'docs';

const repository_root = `${site.repository}/blob/main`;

export const doc_file = (slug: string) => `${docs_folder}/${slug}.md`;

export const doc_path = (slug: string) => `/docs/${slug}`;

export const search_href = (query: string) =>
	query.trim()
		? `/docs/search?q=${encodeURIComponent(query)}`
		: '/docs/search';

export const find_parameter = 'find';

export const has_description = (source: string) =>
	parse_doc(source).description !== undefined;

function linked_file(url: string, from: string) {
	if (url.startsWith('#') || URL.canParse(url)) return undefined;

	return new URL(url, `https://repository/${from}`);
}

function docs_slug({ pathname }: URL) {
	const root = `/${docs_folder}/`;
	const slug = pathname.slice(root.length, -'.md'.length);

	return pathname.startsWith(root) &&
		pathname.endsWith('.md') &&
		!slug.includes('/')
		? slug
		: undefined;
}

export function linked_doc(url: string, from: string) {
	const file = linked_file(url, doc_file(from));

	return file && docs_slug(file);
}

export function doc_href(
	url: string,
	from: string,
	published: ReadonlySet<string>,
) {
	return repository_href(url, doc_file(from), published);
}

export function repository_href(
	url: string,
	from: string,
	published: ReadonlySet<string>,
) {
	const file = linked_file(url, from);

	if (!file) return undefined;

	if (file.pathname === '/security/inventory.md' && !file.hash)
		return '/security/inventory';
	const doc = docs_slug(file);

	return doc && published.has(doc)
		? `${doc_path(doc)}${file.hash}`
		: `${repository_root}${file.pathname}${file.hash}`;
}

const fence = /^ *(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ *\1 *$/gm;

export function docs_linked_from(source: string, from: string) {
	const targets = source
		.replace(fence, '')
		.matchAll(/\]\(([^)\s]+)\)/g)
		.map(([, url = '']) => linked_doc(url, from))
		.filter((slug) => slug !== undefined);

	return [...new Set(targets)];
}

export const with_absolute_links = (
	source: string,
	from: string,
	published: ReadonlySet<string>,
) =>
	source.replace(/\]\(([^)\s]+)\)/g, (link: string, url: string) => {
		const href = doc_href(url, from, published);

		return href ? `](${new URL(href, site.url).href})` : link;
	});
