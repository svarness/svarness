<script lang="ts">
	import Icon from '#lib/components/icon.svelte';
	import * as Accordion from '#lib/components/ui/accordion/index.ts';
	import { doc_path } from '#lib/docs/links.ts';
	import type { DocGroup } from '#lib/docs/types.ts';
	import { docs_copy } from '#lib/messaging.ts';

	type Props = {
		groups: readonly DocGroup[];
		current: string;
	};

	let { groups, current }: Props = $props();

	function reveal(link: HTMLAnchorElement) {
		const menu = link.closest('aside');

		if (!menu) return;

		const observer = new ResizeObserver(() => {
			const item = link.getBoundingClientRect();
			const bounds = menu.getBoundingClientRect();

			if (
				item.height &&
				(item.top < bounds.top || item.bottom > bounds.bottom)
			)
				menu.scrollTop += item.top - bounds.top - bounds.height / 2;
		});

		observer.observe(link);

		return () => observer.disconnect();
	}
</script>

<nav aria-label={docs_copy.nav_label}>
	{#each groups as group (group.title)}
		<h2
			class="mb-2 font-mono text-sm font-semibold text-heading not-first:mt-6"
		>
			{group.title}
		</h2>
		<Accordion.Root
			type="multiple"
			value={group.topics
				.filter(
					(topic) =>
						group.topics.length === 1 ||
						topic.docs.some((doc) => doc.slug === current),
				)
				.map((topic) => topic.title)}
		>
			{#each group.topics as topic (topic.title)}
				<Accordion.Item value={topic.title} class="border-0">
					<Accordion.Trigger
						class="gap-2 py-2 text-sm font-medium text-secondary-foreground max-[52rem]:py-3 max-[52rem]:text-base [&_svg]:size-4"
					>
						{topic.title}
					</Accordion.Trigger>
					<Accordion.Content class="pb-1" hiddenUntilFound>
						<ul class="border-s border-border">
							{#each topic.docs as doc (doc.slug)}
								{const active = $derived(current === doc.slug)}
								<li>
									<a
										class="-ms-px block border-s-2 border-transparent px-3 py-1.5 text-sm/[1.4] text-foreground no-underline hover:bg-primary/7 hover:text-primary aria-[current=page]:border-primary aria-[current=page]:bg-primary/7 aria-[current=page]:font-semibold aria-[current=page]:text-primary max-[52rem]:py-3 max-[52rem]:text-base/[1.4]"
										href={doc_path(doc.slug)}
										aria-current={active ? 'page' : undefined}
										{@attach active ? reveal : undefined}
									>
										{doc.title}
									</a>
								</li>
							{/each}
						</ul>
					</Accordion.Content>
				</Accordion.Item>
			{/each}
		</Accordion.Root>
		<a
			class="mt-1 inline-block py-1.5 font-mono text-[0.8125rem]"
			href={group.action.href}
		>
			{group.action.label}
			<Icon name="arrow-right" size={14} />
		</a>
	{/each}
</nav>
