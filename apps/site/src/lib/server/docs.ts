import { doc_groups, group_docs } from '#lib/docs/groups.ts';
import { docs_linked_from } from '#lib/docs/links.ts';
import type { DocSection } from '#lib/docs/search.ts';
import type {
	DocGroup,
	DocHeading,
	DocLink,
} from '#lib/docs/types.ts';
import { published_description } from '@svarness/domain';
import type { DocumentText } from 'mdsvex';
import * as v from 'valibot';

const metadata_files = import.meta.glob('$repo/docs/*.md', {
	query: '?metadata',
	import: 'metadata',
	eager: true,
});

const text_files = import.meta.glob<DocumentText>('$repo/docs/*.md', {
	query: '?text',
	import: 'default',
	eager: true,
});

const source_files = import.meta.glob<string>('$repo/docs/*.md', {
	query: '?raw',
	import: 'default',
	eager: true,
});

export const slug_of = (file: string) =>
	file.slice(file.lastIndexOf('/') + 1, -'.md'.length);

const by_slug = <T>(files: Record<string, T>) =>
	new Map(
		Object.entries(files).map(([file, value]) => [
			slug_of(file),
			value,
		]),
	);

const sources = by_slug(source_files);
const texts = by_slug(text_files);

export const doc_source = (slug: string) => sources.get(slug);

const front_matter = v.object({
	title: v.pipe(v.string(), v.minLength(1)),
	description: v.optional(v.string()),
});

const doc_meta = new Map(
	[...by_slug(metadata_files)].flatMap(([slug, metadata]) => {
		const result = v.safeParse(front_matter, metadata);

		if (!result.success)
			throw new Error(
				`docs/${slug}.md: front matter ${v.summarize(result.issues)}`,
			);
		const { title, description: raw } = result.output;
		const description = published_description(raw);

		return description ? [[slug, { slug, title, description }]] : [];
	}),
);

export const find_doc = (slug: string) => doc_meta.get(slug);

export const doc_slugs: readonly string[] = [...doc_meta.keys()];

export const published_slugs = new Set(doc_slugs);

export const doc_menu: readonly DocGroup[] = doc_groups.map(
	({ topics, ...group }) => ({
		...group,
		topics: topics.map(({ title, docs: slugs }) => ({
			title,
			docs: slugs.flatMap((slug) => find_doc(slug) ?? []),
		})),
	}),
);

export const docs: readonly DocLink[] = doc_menu.flatMap(group_docs);

const sections_of = (slug: string) => texts.get(slug)?.sections ?? [];

export const doc_headings = (slug: string) =>
	outline_headings(sections_of(slug));

export const outline_headings = (
	sections: DocumentText['sections'],
): DocHeading[] =>
	sections.flatMap(({ id, heading, depth }) =>
		id && (depth === 2 || depth === 3)
			? [{ id, text: heading, depth }]
			: [],
	);

export const doc_targets = (slug: string) =>
	docs_linked_from(doc_source(slug) ?? '', slug);

export const doc_sections: readonly DocSection[] = docs.flatMap(
	({ slug, title, description }) =>
		sections_of(slug).map((section) => ({
			slug,
			title,
			description,
			id: section.depth > 1 ? (section.id ?? '') : '',
			heading: section.depth > 1 ? section.heading : '',
			text: section.text,
		})),
);
