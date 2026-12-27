<script lang="ts">
	import { search_href } from '#lib/docs/links.ts';
	import { doc_search_sections as sections } from '#lib/docs/sections.svelte.ts';
	import { chrome_copy, docs_copy } from '#lib/messaging.ts';
	import { package_manager } from '#lib/package-manager.svelte.ts';
	import { palette_actions, palette_results } from '#lib/palette.ts';
	import type { SiteTheme } from '#lib/themes.ts';
	import { beforeNavigate, goto } from '$app/navigation';
	import Marked from './docs/marked.svelte';
	import Icon from './icon.svelte';
	import * as Command from './ui/command/index.ts';

	let {
		themes,
		pick,
		chosen,
	}: {
		themes: readonly SiteTheme[];
		pick: (slug: string) => void;
		chosen: string;
	} = $props();

	let open = $state(false);
	let query = $state('');
	let status = $state('');

	const actions = $derived(
		palette_actions(package_manager.current, themes),
	);

	const items = $derived(
		palette_results(actions, sections.all, query),
	);

	const icons = { doc: 'book', demo: 'play', copy: 'copy' } as const;

	beforeNavigate(() => (open = false));

	export function show() {
		query = '';
		status = '';
		open = true;
		void sections.load();
	}

	async function choose(item: (typeof items)[number]) {
		if (item.kind === 'copy') {
			try {
				await navigator.clipboard.writeText(item.command);
				status = `${chrome_copy.copy.done}: ${item.command}`;
			} catch {
				status = `${chrome_copy.copy.failed}: ${item.command}`;
			}

			return;
		}

		open = false;

		if (item.kind === 'theme') pick(item.theme.slug);
		else void goto(item.href);
	}

	function shortcut(event: KeyboardEvent) {
		if (
			event.defaultPrevented ||
			event.isComposing ||
			event.altKey ||
			event.shiftKey ||
			!(event.ctrlKey || event.metaKey) ||
			event.key.toLowerCase() !== 'k'
		)
			return;

		event.preventDefault();

		if (open) open = false;
		else show();
	}
</script>

<svelte:window onkeydown={shortcut} />

<Command.Dialog
	bind:open
	title="Command palette"
	description="Search docs and commands"
	label="Search docs and commands"
	shouldFilter={false}
	vimBindings={false}
	loop
>
	<Command.Input
		placeholder="Docs and commands"
		aria-label="Search docs and commands"
		bind:value={query}
		oninput={() => (status = '')}
	/>
	<Command.List aria-label="Results">
		{#each
			items as item (`${item.kind}-${item.label}-${item.detail}`)
		}
			<Command.Item
				value={`${item.kind}-${item.label}-${item.detail}`}
				onSelect={() => choose(item)}
			>
				{#if item.kind === 'theme'}
					<span
						class="grid size-4.5 shrink-0 place-items-center rounded-full border-2 border-current"
						style:background={item.theme.background}
						style:color={item.theme.accent}
					>
						{#if chosen === item.theme.slug}
							<Icon name="check" size={14} />
						{/if}
					</span>
				{:else if item.kind === 'page'}
					<Icon name={item.icon} />
				{:else}
					<Icon name={icons[item.kind]} />
				{/if}
				<span class="font-medium wrap-anywhere text-foreground">
					<Marked text={item.label} {query} />
				</span>
				<small
					class="col-start-2 font-mono text-[0.8125rem] text-secondary-foreground sm:ml-auto sm:max-w-[46%] sm:text-right"
				>
					{item.detail}
				</small>
			</Command.Item>
		{/each}
	</Command.List>
	<div
		class="border-t px-5 py-3 font-mono text-[0.8125rem] text-secondary-foreground"
	>
		<p role="status">
			{#if status}
				{status}
			{:else if sections.progress === 'loading'}
				{docs_copy.search.loading}
			{:else if sections.progress === 'failed'}
				{docs_copy.search.failed}
			{:else if !items.length}
				No matching pages or commands.
			{:else}
				<span class="pointer-coarse:hidden">
					Use arrow keys to navigate and Enter to select.
				</span><span class="hidden pointer-coarse:inline">
					Select a page or command.
				</span>
			{/if}
		</p>
		{#if query.trim()}
			<a class="mt-2 inline-block" href={search_href(query)}>
				View full search results
			</a>
		{/if}
	</div>
</Command.Dialog>
