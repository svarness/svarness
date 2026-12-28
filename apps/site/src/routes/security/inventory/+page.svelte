<script lang="ts">
	import CopyButton from '#lib/components/copy-button.svelte';
	import Icon from '#lib/components/icon.svelte';
	import Seo from '#lib/components/seo.svelte';
	import * as Accordion from '#lib/components/ui/accordion/index.ts';
	import Button from '#lib/components/ui/button/button.svelte';
	import { chrome_copy } from '#lib/messaging.ts';
	import { security_card } from '#lib/og/cards.ts';
	import { site } from '#lib/site.ts';
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let reports = $derived(data.reports);

	onMount(async () => {
		try {
			const response = await fetch(resolve('/api/inventories'));

			if (!response.ok) return;
			const latest: typeof reports = await response.json();

			if (latest.length >= reports.length) reports = latest;
		} catch {
			// Keep the prerendered downloads if the Worker is unavailable.
		}
	});
</script>

<Seo
	title="Release inventories"
	description="Download CycloneDX software bills of materials for the svarness CLI, Code Mode and official extensions. Check archive integrity, dependencies and licence review notes."
	path="/security/inventory"
	card={security_card}
/>

<main class="mx-auto max-w-4xl px-gutter py-[clamp(2.5rem,6vw,5rem)]">
	<Button variant="link" size="sm" href={resolve('/security')}>
		<Icon name="previous" size={16} />{chrome_copy.security}
	</Button>
	<h1
		class="mt-4 font-mono text-[clamp(1.65rem,5vw,2rem)] font-semibold tracking-tight text-heading"
	>
		Release inventories
	</h1>
	<p class="mt-4 max-w-measure text-lg">
		Each software bill of materials (SBOM) lists bundled code,
		dependencies resolved in a clean install, declared licences and
		detected binaries. Choose the package, version and platform you’re
		reviewing.
	</p>
	<p class="mt-4 max-w-measure">
		We matched each archive’s SHA-512 checksum against npm. This
		checks the package bytes, not who built them. Your installation
		may resolve different dependencies.
		<a href="#verify">How to verify a download</a>
	</p>

	<Accordion.Root type="multiple" class="my-8 border-t">
		{#each reports as report (report.file)}
			{const spec = $derived(`${report.name}@${report.version}`)}
			{const command = $derived(`npm view ${spec} dist.integrity`)}
			<Accordion.Item value={report.file} class="pt-5">
				<div
					class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3"
				>
					<div>
						<h2
							class="font-mono text-base font-semibold wrap-anywhere"
						>
							{report.name}<span class="text-secondary-foreground">
								@{report.version}
							</span>
						</h2>
						<p class="mt-1 text-sm text-muted-foreground">
							{report.platform} · {report.count}
							{report.count === 1 ? 'dependency' : 'dependencies'}
							{#if report.review.length}
								· {report.review.length}
								{report.review.length === 1
									? 'review note'
									: 'review notes'}
							{/if}
						</p>
					</div>
					<Button
						variant="outline"
						size="sm"
						href={report.url}
						download={report.file}
					>
						<Icon name="arrow-down" size={16} /> Download CycloneDX
						JSON<span class="sr-only">
							for {spec}
							{report.platform}
						</span>
					</Button>
				</div>
				<Accordion.Trigger
					class="py-3 text-sm font-medium text-secondary-foreground [&_svg]:size-4"
				>
					<span>
						Integrity and licence details<span class="sr-only">
							for {spec}
							{report.platform}
						</span>
					</span>
				</Accordion.Trigger>
				<Accordion.Content
					hiddenUntilFound
					class="max-w-none text-sm text-foreground"
				>
					<div class="rounded-lg bg-card p-4">
						<p>
							<a
								href={`https://www.npmjs.com/package/${report.name}/v/${report.version}`}
							>
								npm package
							</a>
							·
							<a href={`${site.repository}/tree/${report.revision}`}>
								Source {report.revision.slice(0, 8)}
							</a>
						</p>
						<div class="mt-3 flex items-center gap-2">
							<code class="min-w-0 flex-1 wrap-anywhere">
								{command}
							</code>
							<CopyButton
								value={command}
								label={`Copy npm command for ${spec}`}
							/>
						</div>
						<div class="mt-2 flex items-center gap-2">
							<code class="min-w-0 flex-1 break-all text-code">
								{report.integrity}
							</code>
							<CopyButton
								value={report.integrity}
								label={`Copy checksum for ${spec}`}
							/>
						</div>
						{#if report.modified}
							<p class="mt-3">
								The source checkout was modified for this inspection.
								<a
									href={`${site.repository}/blob/main/security/inventory.md#historical-reports`}
								>
									Rebuild notes
								</a>
							</p>
						{/if}
						{#if report.review.length}
							<p class="mt-4">
								Check these entries manually. A missing file does not
								establish a licence violation.
							</p>
							<ul class="mt-2 list-disc space-y-1 pl-5 wrap-anywhere">
								{#each report.review as note (note)}
									<li>
										{note}
									</li>
								{/each}
							</ul>
						{/if}
					</div>
				</Accordion.Content>
			</Accordion.Item>
		{:else}
			<p class="py-5">
				The inventory list is unavailable.
				<a href={`${site.repository}/releases`}>
					Download SBOMs from GitHub Releases
				</a>.
			</p>
		{/each}
	</Accordion.Root>

	<section class="prose">
		<h2 id="verify">How to verify a download</h2>
		<p>
			Open the package’s integrity details and run the npm command
			shown there. Compare the result with
			<code>svarness:integrity</code> in the downloaded report. The
			checksum covers the npm tarball, not the JSON file.
		</p>
		<p>
			If the values differ, don’t use the report for that release. The
			<a href={`${site.repository}/blob/main/security/inventory.md`}>
				verification guide
			</a>
			shows how to hash the archive itself, interpret the licence
			fields and check provenance separately.
		</p>
	</section>
</main>
