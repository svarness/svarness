<script lang="ts">
	import type { DocHeading } from '#lib/docs/types.ts';
	import { doc_commands, docs_copy } from '#lib/messaging.ts';
	import { package_manager } from '#lib/package-manager.svelte.ts';

	let { headings }: { headings: readonly DocHeading[] } = $props();

	let active = $state('');

	function follow_headings() {
		const observer = new IntersectionObserver(
			(entries) => {
				const top = entries
					.filter((entry) => entry.isIntersecting)
					.sort(
						(a, b) =>
							a.boundingClientRect.top - b.boundingClientRect.top,
					)
					.at(0);

				if (top) active = top.target.id;
			},
			{ rootMargin: '-64px 0px -70% 0px' },
		);

		for (const { id } of headings) {
			const element = document.getElementById(id);

			if (element) observer.observe(element);
		}

		return () => observer.disconnect();
	}
</script>

<nav
	class="text-[0.8125rem]"
	aria-labelledby="on-this-page"
	{@attach follow_headings}
>
	<h2
		id="on-this-page"
		class="mb-3 font-mono text-[0.75rem] font-medium text-muted-foreground max-[72rem]:hidden"
	>
		{docs_copy.on_this_page}
	</h2>
	<ul class="border-s border-border">
		{#each headings as heading (heading.id)}
			<li class={{ 'ps-3': heading.depth > 2 }}>
				<a
					class="-ms-px block border-s-2 border-transparent py-1 ps-3 text-muted-foreground no-underline hover:text-foreground aria-[current=location]:border-primary aria-[current=location]:text-foreground max-[72rem]:py-2.5 max-[72rem]:text-[0.9375rem] max-[72rem]:text-foreground"
					href={`#${heading.id}`}
					aria-current={
						active === heading.id ? 'location' : undefined
					}
				>
					{doc_commands(heading.text, package_manager.current)}
				</a>
			</li>
		{/each}
	</ul>
</nav>
