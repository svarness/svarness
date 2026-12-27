<script lang="ts">
	import HarnessHeadline from '#lib/components/harness-headline.svelte';
	import Icon from '#lib/components/icon.svelte';
	import Seo from '#lib/components/seo.svelte';
	import { doc_path } from '#lib/docs/links.ts';
	import { chrome_copy } from '#lib/messaging.ts';
	import { resolve } from '$app/paths';
	import Comparison from './comparison.md';
	import Features from './features.md';
</script>

<Seo
	title={chrome_copy.about}
	path="/about"
	description="svarness is an open-source terminal coding agent. Inspect changes in live replies, coordinate agents and compare models on your own code and tests."
/>

<main
	class="mx-auto max-w-page px-gutter py-[clamp(2.5rem,6vw,5rem)]"
>
	<article class="prose mx-auto">
		<h1>{chrome_copy.about}</h1>
		<p class="text-xl leading-relaxed">
			svarness is an open-source coding agent for the terminal. Pick a
			model, describe a change and inspect the edits and test results
			right in the conversation.
		</p>
		<HarnessHeadline />
		<p>
			You can also use the work you’ve just done to answer questions
			like “Could a cheaper model have fixed that?” or “Did adding a
			reviewer help?” Replay the task with different agents and judge
			the results against your own tests.
		</p>

		<h2>What a reply can do</h2>
		<div
			class="[&_table]:w-full [&_td:first-child]:w-1/3 [&_thead]:bg-card [&_th]:text-foreground max-sm:[&_td]:px-2 max-sm:[&_th]:px-2"
		>
			<Comparison />
		</div>
		<p>
			svarness uses <a href="https://mdsvex.com/">mdsvex</a> to parse
			Penguin-Flavoured Markdown (PFM) as the model streams its reply.
			<a href={doc_path('components')}>Directives</a> turn short
			pieces of Markdown into components. For example,
			<code>:status[Passed](kind=success)</code> produces the badge in the
			table above.
		</p>
		<p>
			For a custom <a href={doc_path('views')}>view</a>, the model can
			combine charts, trees and progress bars in a restricted Svelte
			template. A read-only script supplies the data. OpenTUI draws
			the result in your terminal.
		</p>

		<h2>Compare models and workflows</h2>
		<p>
			Ask in chat to <a href={doc_path('workflows')}>save a replay</a>
			with a test that fails before the fix. Try another model or run the
			same task with and without a review step. Compare pass rates, cost
			per pass and time per attempt. Save the approach that works as an
			editable <a href={doc_path('skills')}>project skill</a>.
		</p>
		<p>
			<a href={`${resolve('/')}?demo=workflows#showcase`}>
				See what a second agent cost on a TypeScript rename
			</a> and compare the two runs.
		</p>

		<h2>Work across sessions and projects</h2>
		<p>
			Search <a href={doc_path('sessions')}>past sessions</a> for a decision
			in the current project, or send a handoff to another open session
			on the same machine, even in a different repository.
		</p>
		<p>
			Delegate work to <a href={doc_path('agents')}>
				background agents
			</a>
			locally or in a
			<a href={doc_path('sandboxes')}>
				Daytona or Docker Cloud sandbox
			</a>. Sandbox changes come back on a separate Git branch. Follow
			the live trace in the terminal or inspect tool calls, timings
			and costs in the read-only
			<a href={doc_path('observability')}>observability dashboard</a>.
		</p>

		<h2>Make it yours</h2>
		<p>
			<a href={doc_path('talk')}>Dictate with Deepgram</a>, choose how
			to <a href={doc_path('queue')}>deliver queued messages</a>, and
			edit your part of the system prompt in
			<a href={doc_path('settings')}>settings</a>.
		</p>
		<p>
			svarness connects to <a href={doc_path('providers')}>
				model providers
			</a>
			through its built-in runtime. <a href="https://pi.dev/">Pi</a>
			inspired how extensions work in svarness.
		</p>

		<h2>Build on the Harness API</h2>
		<p>
			<a href={doc_path('talk')}>Talk</a> listens for a held key.
			<a href={doc_path('mcp')}>MCP</a> updates the tools available to the
			model as servers connect. Your own JavaScript or TypeScript extensions
			can use those same hooks, open a picker, edit a draft or add a slash
			command.
		</p>
		<p>
			<a href={doc_path('custom-extensions')}>Write an extension</a>
			or ask the agent to build one. It can look up the
			<a href={doc_path('extension-api')}>API</a> for the version
			you’re running. Keep personal extensions in your config or share
			one with your team in <code>.svarness/extensions/</code>.
			Project extensions load automatically only in
			<a href={doc_path('trust')}>trusted projects</a>.
		</p>
		<p>
			Turn installed extensions on or off in
			<a href={doc_path('settings') + '#extensions'}>
				F2 <Icon name="arrow-right" size={16} /> Extensions
			</a>. Run <code>/reload</code> to apply the changes without leaving
			your session.
		</p>
	</article>

	<section
		class="prose mx-auto max-w-none"
		aria-labelledby="harnesses"
	>
		<h2 id="harnesses">How coding harnesses compare</h2>
		<p class="max-w-measure">
			Compare how five terminal harnesses handle common tasks. Follow
			the links for setup details and examples.
			<span class="max-[69rem]:block min-[69rem]:hidden">
				Scroll across to see all five.
			</span>
		</p>
		<div
			class={[
				'relative scroll-ps-28 overflow-x-auto rounded-lg border',
				'[&_table]:table [&_table]:w-full [&_table]:min-w-5xl [&_table]:table-fixed [&_table]:overflow-visible',
				'[&_thead]:bg-card [&_th]:text-foreground [&_tr>:nth-child(2)]:bg-primary/5',
				'[&_tr>:first-child]:sticky [&_tr>:first-child]:left-0 [&_tr>:first-child]:w-28 [&_tr>:first-child]:bg-card [&_tr>:first-child]:font-semibold',
			]}
		>
			<Features />
		</div>
		<p>
			<a href={doc_path('getting-started')}>Try the offline demo</a> without
			an API key.
		</p>
	</section>
</main>
