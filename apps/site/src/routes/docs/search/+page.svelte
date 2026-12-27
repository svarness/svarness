<script lang="ts">
	import Marked from '#lib/components/docs/marked.svelte';
	import SearchField from '#lib/components/docs/search-field.svelte';
	import Icon from '#lib/components/icon.svelte';
	import Seo from '#lib/components/seo.svelte';
	import { search_href } from '#lib/docs/links.ts';
	import { search_docs, section_href } from '#lib/docs/search.ts';
	import { doc_search_sections } from '#lib/docs/sections.svelte.ts';
	import { docs_copy } from '#lib/messaging.ts';
	import { docs_card } from '#lib/og/cards.ts';
	import { browser } from '$app/env';
	import { afterNavigate, snapshot } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { onMount } from 'svelte';

	const copy = docs_copy.search;
	const most_hits = 30;

	let query = $derived(
		browser ? (page.url.searchParams.get('q') ?? '') : '',
	);

	snapshot({
		capture: () => query,
		restore: (value) => (query = value),
	});

	afterNavigate(({ to, type }) => {
		if (type !== 'popstate' && to?.url.hash === '#search')
			document.getElementById('search')?.focus();
	});

	const hits = $derived(
		search_docs(doc_search_sections.all, query, most_hits + 1),
	);

	const summary = $derived.by(() => {
		if (doc_search_sections.progress === 'failed') return copy.failed;

		if (!query.trim()) return copy.type;

		if (doc_search_sections.progress !== 'ready') return copy.loading;

		return copy.found(
			Math.min(hits.length, most_hits),
			hits.length > most_hits,
		);
	});

	onMount(() => void doc_search_sections.load());
</script>

<Seo
	card={docs_card}
	title={copy.title}
	description={copy.description}
	path="/docs/search"
/>

<div class="mx-auto grid max-w-3xl grid-cols-1 gap-5">
	<a
		class="flex items-center justify-self-start gap-2 font-mono text-sm leading-[normal] text-secondary-foreground hover:text-link"
		href={resolve('/docs')}
	>
		<Icon name="previous" size={16} />
		{docs_copy.index}
	</a>
	<h1
		class="text-[clamp(2rem,4vw,2.75rem)] font-bold leading-[1.2] tracking-[-0.04em] text-heading"
	>
		{copy.title}
	</h1>
	<SearchField {query} onquery={(value) => (query = value)} />
	<p class="text-[0.9375rem] text-secondary-foreground" role="status">
		{summary}
	</p>
	{#if !query.trim() && doc_search_sections.progress !== 'failed'}
		<div class="flex flex-wrap gap-3">
			{#each copy.suggestions as suggestion (suggestion)}
				<a
					class="rounded-lg border border-border p-3 font-mono text-sm leading-[normal] text-link no-underline hover:border-primary hover:bg-card"
					href={search_href(suggestion)}
				>
					{suggestion}
				</a>
			{/each}
		</div>
	{:else if hits.length}
		<ol>
			{#each
				hits.slice(0, most_hits) as {
					section,
					excerpt,
				} (section.slug)
			}
				<li>
					<a
						class="group block border-t border-border py-5 text-secondary-foreground no-underline"
						href={section_href(section, query)}
					>
						<strong
							class="mb-1.5 block font-mono text-base font-semibold text-heading group-hover:text-link group-hover:underline"
						>
							<Marked text={section.title} {query} />
							{#if section.heading}
								<Icon name="next" size={16} />
								<Marked text={section.heading} {query} />
							{/if}
						</strong>
						<Marked text={excerpt} {query} />
					</a>
				</li>
			{/each}
		</ol>
	{/if}
</div>
