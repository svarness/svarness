<script lang="ts">
	import SearchField from '#lib/components/docs/search-field.svelte';
	import Icon from '#lib/components/icon.svelte';
	import Seo from '#lib/components/seo.svelte';
	import * as Accordion from '#lib/components/ui/accordion/index.ts';
	import { doc_path } from '#lib/docs/links.ts';
	import { docs_copy } from '#lib/messaging.ts';
	import { docs_card } from '#lib/og/cards.ts';
	import { docs_data } from '#lib/structured-data.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<Seo
	card={docs_card}
	data={docs_data}
	title={docs_copy.title}
	description={docs_copy.description}
	path="/docs"
/>

<div
	class="mt-3 mb-8 grid grid-cols-1 items-center gap-[clamp(1rem,3vw,2.5rem)] sm:grid-cols-2"
>
	<div>
		<h1
			class="text-[clamp(2.5rem,5vw,3.5rem)] font-bold leading-none tracking-[-0.045em] text-heading"
		>
			{docs_copy.title}
		</h1>
		<p
			class="mt-3.5 max-w-[46ch] text-[1.125rem] text-secondary-foreground"
		>
			{docs_copy.description}
		</p>
	</div>
	<SearchField />
</div>

<nav aria-label={docs_copy.nav_label} class="divide-y">
	<div class="flex flex-wrap gap-x-5 gap-y-3 pb-5 font-mono text-sm">
		{#each data.groups as group (group.id)}
			<a href={'#' + group.id}>
				{group.title}
				<Icon name="arrow-down" size={14} />
			</a>
		{/each}
	</div>
	{#each data.groups as group (group.title)}
		<section
			id={group.id}
			class="grid gap-6 py-8 min-[64rem]:grid-cols-[1fr_3fr] min-[64rem]:gap-10"
		>
			<div>
				<h2 class="font-mono text-xl font-semibold text-heading">
					{group.title}
				</h2>
				<p class="mt-2 max-w-[46ch] text-secondary-foreground">
					{group.description}
				</p>
				<a
					class="mt-3 inline-flex items-center gap-1 font-mono text-sm"
					href={group.action.href}
				>
					{group.action.label}
					<Icon name="next" size={15} />
				</a>
			</div>
			<div
				class="grid gap-x-6 gap-y-5 sm:grid-cols-2 min-[52rem]:grid-cols-3"
			>
				{#each group.topics as topic (topic.title)}
					<div>
						<h3
							class="font-mono text-base font-semibold text-foreground"
						>
							{topic.title}
						</h3>
						<ul class="mt-2">
							{#each topic.docs as doc (doc.slug)}
								<li>
									<a
										class="block py-2.5 text-foreground no-underline hover:text-link hover:underline sm:py-1.5"
										href={doc_path(doc.slug)}
									>
										{doc.title}
									</a>
								</li>
							{/each}
						</ul>
					</div>
				{/each}
			</div>
		</section>
	{/each}
</nav>

<section
	class="grid gap-5 border-t pt-8 md:grid-cols-[1fr_2fr]"
	aria-labelledby="questions"
>
	<h2 id="questions" class="text-2xl font-semibold">
		Common questions
	</h2>
	<Accordion.Root type="multiple">
		{#each
			docs_copy.questions as [
				question,
				answer,
				title,
				slug,
			] (question)
		}
			<Accordion.Item value={question}>
				<Accordion.Trigger>{question}</Accordion.Trigger>
				<Accordion.Content>
					<p>{answer} <a href={doc_path(slug)}>{title}</a></p>
				</Accordion.Content>
			</Accordion.Item>
		{/each}
	</Accordion.Root>
</section>
