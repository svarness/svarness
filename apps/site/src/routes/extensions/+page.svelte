<script lang="ts">
	import CopyButton from '#lib/components/copy-button.svelte';
	import Icon from '#lib/components/icon.svelte';
	import PackageManagerPicker from '#lib/components/landing/package-manager-picker.svelte';
	import SelectionPicker from '#lib/components/selection-picker.svelte';
	import Seo from '#lib/components/seo.svelte';
	import * as Select from '#lib/components/ui/select/index.ts';
	import { doc_path } from '#lib/docs/links.ts';
	import {
		extension_cards,
		filter_cards,
		type Card,
	} from '#lib/extensions.ts';
	import {
		chrome_copy,
		install_prompt,
		launch_command,
	} from '#lib/messaging.ts';
	import { package_manager } from '#lib/package-manager.svelte.ts';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const filters = [
		{
			key: 'type',
			label: 'Extension type',
			items: [
				{ value: 'all', label: 'All extensions' },
				{ value: 'official', label: 'Official' },
				{ value: 'community', label: 'Community' },
			],
		},
		{
			key: 'sort',
			label: 'Sort extensions',
			items: [
				{ value: 'default', label: 'Official first' },
				{ value: 'downloads', label: 'Most downloads' },
				{ value: 'name', label: 'Name A–Z' },
			],
		},
	];

	const methods = [
		{ id: 'chat', label: 'Ask in chat' },
		{ id: 'terminal', label: 'Terminal' },
	] as const;

	let method = $state<(typeof methods)[number]['id']>('chat');
	const terminal = $derived(method === 'terminal');
	let project = $state(false);

	let mounted = $state(false);
	let listings = $derived(data.listings);

	// Hydrate the same card order and image URLs that were prerendered.
	onMount(async () => {
		mounted = true;

		if (data.latest) listings = await data.latest;
	});

	const current = $derived(page.shallow?.url ?? page.url);

	const params = $derived(
		new URLSearchParams(mounted ? current.search : ''),
	);

	const cards = $derived(extension_cards(data.extensions, listings));

	const results = $derived(filter_cards(cards, params));
	const publisher = $derived(params.get('name'));

	function change(key: string, value: string) {
		const url = new URL(current.href);

		if (value) url.searchParams.set(key, value);
		else url.searchParams.delete(key);
		void goto(url, { shallow: true, replace: true });
	}

	function installation(item: Card) {
		if (!terminal) return install_prompt(item, project);

		const scope = project ? ' --project' : '';

		return item.packages
			.map((name) =>
				launch_command(
					package_manager.current,
					`install npm:${name}${scope}`,
				),
			)
			.join('\n');
	}
</script>

<Seo
	title={chrome_copy.extensions}
	path="/extensions"
	description="Find official and community svarness extensions by name or publisher, copy an install command or ask in chat."
/>

<main class="mx-auto max-w-page px-gutter py-[clamp(2rem,5vw,4rem)]">
	<header
		class="grid gap-6 border-b pb-8 lg:grid-cols-2 lg:items-center lg:gap-12"
	>
		<div>
			<h1
				class="font-mono text-[clamp(2rem,5vw,3.5rem)] leading-tight font-bold tracking-tight text-heading"
			>
				{chrome_copy.extensions}
			</h1>
			<p class="mt-3 max-w-[50ch] text-lg">
				Choose what to add to svarness. Copy a request into a live
				chat or run the command in your terminal.
			</p>
			<nav
				class="mt-5 flex flex-wrap gap-x-5 gap-y-2 font-mono text-sm"
				aria-label="Extension types"
			>
				<a href="#official">Browse extensions</a><a href="#community">
					Publish
				</a><a href="#custom">Custom</a>
			</nav>
		</div>
		<div class="border-l-2 border-primary pl-5">
			<h2 class="font-mono font-bold">After installation</h2>
			<p class="mt-2 text-secondary-foreground">
				Run <code>/reload</code> in your session, then
				<code>/extensions</code>
				to see what loaded. Turn packages on or off in
				<a href={doc_path('settings') + '#extensions'}>
					F2 <Icon name="arrow-right" size={16} /> Extensions
				</a>.
			</p>
		</div>
	</header>

	<section
		id="official"
		aria-label="Extension catalogue"
		class="py-9"
	>
		<div class="flex flex-wrap items-center gap-3">
			<label
				class="flex min-w-0 flex-1 basis-64 items-center gap-3 rounded-lg border border-input bg-card px-3 focus-within:border-primary"
			>
				<Icon name="search" />
				<input
					type="search"
					aria-label="Search extensions"
					placeholder="Search extensions or publishers"
					class="min-w-0 flex-1 py-2.5 outline-none"
					value={params.get('q') ?? ''}
					oninput={(event) => change('q', event.currentTarget.value)}
				/>
			</label>
			{#each filters as { key, label, items } (key)}
				{const selected = $derived(
					items.find((item) => item.value === params.get(key)) ??
						items[0],
				)}
				<Select.Root
					type="single"
					{items}
					value={selected.value}
					allowDeselect={false}
					onValueChange={(value) =>
						change(key, value === items[0].value ? '' : value)
					}
				>
					<Select.Trigger
						aria-label={label}
						class={key === 'type' ? 'h-12 w-36' : 'h-12 w-42'}
					>
						{selected.label}
					</Select.Trigger>
					<Select.Content>
						{#each items as item (item.value)}
							<Select.Item {...item} />
						{/each}
					</Select.Content>
				</Select.Root>
			{/each}
		</div>
		{#if publisher}
			<button
				class="mt-3 rounded-lg border px-3 py-1 font-mono text-sm wrap-anywhere hover:border-primary"
				onclick={() => change('name', '')}
				aria-label={`Remove publisher filter: ${publisher}`}
			>
				Publisher: {publisher} ×
			</button>
		{/if}
		<p class="mt-4 text-secondary-foreground">
			Extensions run with your permissions. Review the publisher and
			code before installing.
			<a href={doc_path('official-extensions')}>
				Choose an official extension
			</a>
			or
			<a href={doc_path('installing-extensions')}>
				manage installed packages
			</a>.
		</p>
		<div class="my-5 flex flex-wrap items-center gap-x-5 gap-y-3">
			<SelectionPicker
				name="install-method"
				legend="Install method"
				options={methods}
				value={method}
				choose={(id) => (method = id)}
			/>
			{#if terminal}<PackageManagerPicker />{/if}
			<label
				class="flex cursor-pointer items-center gap-2 font-mono text-sm"
			>
				<input
					class="size-4 accent-primary"
					type="checkbox"
					bind:checked={project}
				/>This project only
			</label>
		</div>
		<p class="mb-5 text-sm text-secondary-foreground">
			{#if project}
				Project extensions load only in a
				<a href={doc_path('trust')}>trusted workspace</a>.
			{:else}
				Personal extensions load in every workspace.
			{/if}
		</p>
		<p role="status" class="mb-4 text-sm text-secondary-foreground">
			{#if !listings.length}
				Publisher and download data unavailable. Showing official
				guides.
				<a
					href="https://www.npmjs.com/search?q=keywords%3Asvarness-extension"
				>
					Search npm
				</a>
			{:else if !results.length}
				No extensions match these filters.
			{:else}
				{results.length}
				{results.length === 1 ? 'extension' : 'extensions'}
			{/if}
			{#if params.size}
				<button
					class="ml-2 text-link underline"
					onclick={() =>
						goto(page.url.pathname, { shallow: true, replace: true })
					}
				>
					Clear filters
				</button>
			{/if}
		</p>
		<div class="grid gap-5 md:grid-cols-2">
			{#each results as item (item.packages[0])}
				{const listing = $derived(item.listing)}
				{const value = $derived(installation(item))}
				<article
					class="flex min-w-0 flex-col rounded-lg border bg-card/40 p-5 wrap-anywhere sm:p-6"
				>
					<div
						class="flex flex-wrap items-baseline justify-between gap-2"
					>
						<h3 class="font-mono text-xl font-semibold text-heading">
							{item.name}
						</h3>
						{#if item.href}
							<a
								class="font-mono text-sm"
								href={item.href}
								aria-label={`${item.name} guide`}
							>
								Official guide <Icon name="next" size={14} />
							</a>
						{:else}
							<span
								class="font-mono text-sm text-secondary-foreground"
							>
								Community
							</span>
						{/if}
					</div>
					<p
						class="mt-2 flex flex-wrap gap-x-3 font-mono text-[0.8125rem]"
					>
						{#each item.packages as pkg, i (pkg)}
							<span>
								{i ? 'Also install ' : ''}<a
									class="text-secondary-foreground hover:text-link"
									href={`https://www.npmjs.com/package/${pkg}`}
								>
									{pkg}
									<Icon name="external" size={13} />
								</a>
							</span>
						{/each}
					</p>
					{#if listing}
						<p
							class="mt-2 flex flex-wrap gap-x-4 text-sm text-secondary-foreground"
						>
							{#if listing.publisher}
								<button
									class="text-link hover:underline"
									onclick={() =>
										change('name', listing.publisher ?? '')
									}
								>
									By {listing.publisher}
								</button>
							{/if}
							{#if listing.monthly !== undefined}
								<span>
									{listing.monthly.toLocaleString('en')} monthly
									downloads
								</span>
							{/if}
						</p>
					{/if}
					{#if listing?.video}
						<video
							class="mt-4 w-full rounded-lg"
							muted
							controls
							playsinline
							preload="none"
							src={listing.video}
							poster={item.image}
							aria-label={item.name + ' preview'}
						></video>
					{:else if item.image}
						<img
							class="mt-4 w-full rounded-lg"
							loading="lazy"
							referrerpolicy="no-referrer"
							src={item.image}
							alt={item.name + ' preview'}
						/>
					{/if}
					<p class="my-5 flex-1">
						{#each item.next.split('`') as part, i (i)}
							{#if i % 2}
								<code class="text-code">
									{part}
								</code>
							{:else}
								{part}
							{/if}
						{/each}
					</p>
					<div
						class="flex items-center gap-1 rounded-lg border bg-background py-2 pr-1 pl-3 font-mono text-sm"
					>
						<span
							class="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere"
						>
							{value}
						</span>
						<CopyButton
							{value}
							label={`Copy ${item.name} ${terminal ? 'install command' : 'chat request'}`}
						/>
					</div>
				</article>
			{/each}
		</div>
	</section>

	<div class="grid gap-8 border-t pt-8 md:grid-cols-2">
		<section id="community">
			<h2 class="font-mono text-xl font-bold text-heading">
				Community extensions
			</h2>
			<p class="my-3 max-w-[55ch]">
				Publish on npm with the
				<a
					href={
						doc_path('extension-api') + '#publish-an-npm-extension'
					}
				>
					<code>svarness-extension</code> keyword
				</a>
				to appear here.
			</p>
			<div class="flex flex-wrap gap-x-5 gap-y-2">
				<a
					href="https://www.npmjs.com/search?q=keywords%3Asvarness-extension"
				>
					Search npm <Icon name="external" size={14} />
				</a>
				<a
					href={
						doc_path('installing-extensions') +
						'#install-an-npm-extension'
					}
				>
					Install a package
				</a>
			</div>
		</section>
		<section id="custom">
			<h2 class="font-mono text-xl font-bold text-heading">
				Custom extensions
			</h2>
			<p class="my-3 max-w-[55ch]">
				Write one for yourself or your team, or ask svarness to make
				it. Try “Add a personal /review command that walks me through
				my uncommitted changes.”
			</p>
			<div class="flex flex-wrap gap-x-5 gap-y-2">
				<a href={doc_path('custom-extensions')}>Write an extension</a>
				<a href={doc_path('extension-examples')}>See examples</a>
			</div>
		</section>
	</div>
</main>
