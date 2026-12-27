<script lang="ts">
	import { brand } from '#lib/brand.ts';
	import CopyButton from '#lib/components/copy-button.svelte';
	import HarnessHeadline from '#lib/components/harness-headline.svelte';
	import Icon from '#lib/components/icon.svelte';
	import InstallLine from '#lib/components/landing/install-line.svelte';
	import QuickStart from '#lib/components/landing/quick-start.svelte';
	import LiveReel from '#lib/components/live-reel.svelte';
	import Seo from '#lib/components/seo.svelte';
	import * as Accordion from '#lib/components/ui/accordion/index.ts';
	import { doc_path } from '#lib/docs/links.ts';
	import {
		install_prompt,
		landing_copy,
		product,
	} from '#lib/messaging.ts';
	import {
		software_data,
		website_data,
	} from '#lib/structured-data.ts';
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';
	import Reply from './reply.md';
	import markdown from './reply.md?raw';

	let { data }: PageProps = $props();

	const review =
		'Build a /review command for this project. Walk me through my uncommitted changes one file at a time. Remember which files I’ve reviewed on each branch.';
</script>

<Seo
	description={product.description}
	path="/"
	data={[website_data, software_data]}
/>

{#snippet entry(title: string)}
	<h2
		class="font-mono text-[clamp(1.25rem,2.4vw,1.625rem)] leading-snug font-bold tracking-tight text-balance"
	>
		{title}
	</h2>
{/snippet}

{#snippet prompt(value: string, label: string)}
	<div
		class="flex items-start justify-between gap-3 border-l-2 border-primary bg-card/40 py-3 pr-2 pl-4"
	>
		<p class="pt-1 font-mono text-base wrap-anywhere text-foreground">
			{value}
		</p>
		<CopyButton {value} label={`Copy ${label} prompt`} />
	</div>
{/snippet}

<main class="mx-auto max-w-page px-gutter">
	<section
		class="grid items-center gap-x-[clamp(3rem,8vw,8rem)] gap-y-7 py-[clamp(2rem,4vw,3.75rem)] min-[53rem]:grid-cols-[1.4fr_minmax(21rem,1fr)]"
		aria-label="Introduction"
	>
		<div>
			<div class="flex flex-wrap items-baseline gap-x-5 gap-y-2">
				<h1
					class="flex items-center gap-[0.2em] font-mono text-[clamp(2.5rem,7.5vw,6rem)] leading-none font-bold tracking-[-0.045em] max-[53rem]:text-[clamp(2.5rem,12vw,4.5rem)]"
				>
					<img
						src={brand.icon}
						alt=""
						width="60"
						height="60"
						class="mt-[0.2em] size-[0.625em] shrink-0 drop-shadow-[0_0_0.5rem_color-mix(in_srgb,var(--border)_30%,transparent)]"
					/>
					<span
						class="drop-shadow-[0_0_0.75rem_color-mix(in_srgb,var(--border)_55%,transparent)]"
					>
						<span class="text-primary">
							{product.name.slice(0, 2)}
						</span>{product.name.slice(2)}
					</span>
				</h1>
				<a
					href={resolve('/changelog')}
					class="inline-flex items-center gap-1.5 font-mono text-sm text-muted-foreground no-underline hover:text-link hover:underline"
				>
					<Icon name="tag" size={15} />v{data.version}
				</a>
			</div>
			<HarnessHeadline />
			<p class="mt-4 text-xl font-bold text-foreground sm:text-2xl">
				One you can change just by asking.
			</p>
			<p
				class="mt-2 max-w-[50ch] text-[clamp(1.0625rem,1.5vw,1.25rem)] leading-normal text-secondary-foreground"
			>
				{product.summary}
			</p>
			<div
				class="mt-4 flex flex-wrap gap-x-6 gap-y-2 font-mono text-sm"
			>
				<a href={doc_path('getting-started')}>Getting started</a>
				<a href="#extensions">
					Build an extension <Icon name="arrow-down" size={14} />
				</a>
				<a href="#replies">
					Visual replies <Icon name="arrow-down" size={14} />
				</a>
			</div>
		</div>
		<QuickStart node={data.minimum_node} />
	</section>

	<LiveReel />

	<div
		class="mx-auto max-w-272 divide-y py-5 text-[1.0625rem] leading-relaxed text-secondary-foreground [&_h2]:text-foreground [&_code]:text-code [&_section]:grid [&_section]:gap-x-12 [&_section]:gap-y-4 [&_section]:py-[clamp(2rem,4vw,3.5rem)] md:[&_section]:grid-cols-[1fr_2fr] [&_p+p]:mt-4"
	>
		<section id="extensions">
			<div>
				{@render entry('Missing something? Just ask.')}
				<p class="mt-4">
					Describe a command you wish you had. Ask svarness to write
					it for one project or every project you work on.
				</p>
			</div>
			<div>
				{@render prompt(review, '/review')}
				<p class="mt-4">
					Start with
					<a href="?demo=extensions#showcase">
						a simple /review command
					</a>, then ask for changes in the same chat. You get a
					JavaScript or TypeScript file you can edit and commit.
				</p>
				<p>
					Extensions run with your permissions. Review the code, run
					<code>/reload</code>, then try <code>/review</code>.
				</p>
				<p class="flex flex-wrap gap-x-5 gap-y-2">
					<a href={doc_path('custom-extensions') + '#add-a-command'}>
						Add a command
					</a>
					<a href={doc_path('extension-examples')}>See examples</a>
				</p>
			</div>
		</section>
		<section>
			<div>
				{@render entry('Already built for you.')}
				<p class="mt-4">
					Pick an official extension. Paste a request into a live chat
					and svarness can install it for you.
				</p>
				<p>
					<a href={resolve('/extensions')}>
						Browse all extensions
						<Icon name="arrow-right" size={16} />
					</a>
				</p>
			</div>
			<div class="grid gap-5">
				{#each data.extensions as item (item.name)}
					<div>
						<h3 class="mb-2 font-mono text-base font-semibold">
							<a href={item.href}>{item.name}</a>
						</h3>
						{@render prompt(install_prompt(item), item.name)}
					</div>
				{/each}
				<p>
					Run <code>/reload</code>, then <code>/extensions</code> to
					see what loaded.
				</p>
			</div>
		</section>
		<section id="replies">
			<div>
				{@render entry('More than Markdown.')}
				<p class="mt-4">
					<a href="https://mdsvex.com/">mdsvex</a> parses Markdown as
					the reply streams in. Svelte turns short
					<a href={doc_path('components')}>directives</a> into badges,
					charts, file trees and expandable details in your terminal.
				</p>
			</div>
			<div>
				<div class="rounded-lg border bg-card/40 font-mono text-sm">
					<div class="border-b p-4 text-foreground"><Reply /></div>
					<Accordion.Root type="single">
						<Accordion.Item value="markdown" class="border-0">
							<Accordion.Trigger
								class="px-4 text-sm font-normal text-link hover:underline"
							>
								Show the Markdown
							</Accordion.Trigger>
							<Accordion.Content
								hiddenUntilFound
								class="px-4 pb-4 text-sm"
							>
								<pre class="whitespace-pre-wrap wrap-break-word"><code
										>{markdown.trim()}</code
									></pre>
							</Accordion.Content>
						</Accordion.Item>
					</Accordion.Root>
				</div>
				<p class="mt-4">
					<a href="?demo=components#showcase">Open a failing test</a>
					from a release report. For something custom, ask for a
					<a href={doc_path('views')}>terminal view</a>
					that <a href="?demo=views#showcase">charts slow tests</a> or
					even
					<a href="?demo=art#showcase">
						draws a sunset, a koi pond and a satellite tracker
					</a>.
				</p>
			</div>
		</section>
		<section>
			{@render entry('Do more with agents.')}
			<div>
				<p>
					Ask one agent to reproduce a checkout failure while another
					reviews the code.
					<a href="?demo=agents#showcase">
						Follow both investigations
					</a>
					without leaving your conversation.
				</p>
				<p>
					Add
					<a href={doc_path('agents') + '#rooms'}>Collaboration</a>
					to join the discussion in a shared room, or run agents in
					<a href={doc_path('sandboxes')}>remote sandboxes</a>.
				</p>
			</div>
		</section>
		<section>
			{@render entry('Question the process.')}
			<p>
				Was the second agent worth it? Use
				<a href={doc_path('workflows')}>Workflows</a>
				to
				<a href="?demo=workflows#showcase">
					replay a task with and without a reviewer
				</a>. Compare time, cost and test results. Save what worked as
				a <a href={doc_path('skills')}>project skill</a>.
			</p>
		</section>
		<section>
			<div>
				{@render entry('Get started.')}
				<p class="mt-4">
					Try a file edit in a temporary folder, without a provider or
					API key.
				</p>
			</div>
			<div>
				<InstallLine description={landing_copy.demo} args="--demo" />
				<p class="mt-4">
					Ready to build an extension?
					<a
						href={
							doc_path('getting-started') +
							'#start-your-first-session'
						}
					>
						Start a live session
					</a>
					in your project.
				</p>
			</div>
		</section>
	</div>
</main>
