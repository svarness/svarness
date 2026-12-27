<script lang="ts">
	import Button from '#lib/components/ui/button/button.svelte';
	import * as Card from '#lib/components/ui/card/index.ts';
	import * as Collapsible from '#lib/components/ui/collapsible/index.ts';
	import Kbd from '#lib/components/ui/kbd/kbd.svelte';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import type { DashboardContext } from '@svarness/domain';
	import HighlightedCode from '../../highlighted-code.svelte';

	let { info }: { info?: DashboardContext } = $props();
	let feedback = $state('');
	let copying = $state('');

	const facts = $derived([
		['Workspace', info?.workspace],
		['Title', info?.title],
		['Provider', info?.provider],
		['Model', info?.model],
		['Reasoning', info?.reasoning],
	]);

	async function copy_prompt(label: string, text: string) {
		copying = label;

		try {
			await navigator.clipboard.writeText(text);
			feedback = 'Copied';
		} catch {
			feedback = 'Clipboard unavailable. Select the text to copy it.';
		}
	}
</script>

{#snippet prompt(label: string, text?: string, truncated = false)}
	{#if text}
		<Collapsible.Root>
			<Collapsible.Trigger>
				<ChevronRight class="group-aria-expanded:rotate-90" />
				{label}
				<span class="muted">
					· {text.length.toLocaleString()} characters{truncated
						? ' (truncated)'
						: ''}
				</span>
			</Collapsible.Trigger>
			<Collapsible.Content>
				<pre class="trace-text"><HighlightedCode
						code={text}
						language="markdown"
					/></pre>
				<Button
					aria-keyshortcuts="Enter"
					onclick={() => copy_prompt(label, text)}
					onblur={() => (feedback = '')}
				>
					Copy {truncated ? 'preview' : 'prompt'}
					<Kbd>Enter</Kbd>
				</Button>
				<span role="status">{copying === label ? feedback : ''}</span>
			</Collapsible.Content>
		</Collapsible.Root>
	{:else}
		<p class="muted">{label} unavailable.</p>
	{/if}
{/snippet}

{#if info}
	<Card.Root role="region" aria-label="Session context">
		<dl
			class="totals"
			style="grid-template-columns:max-content minmax(0,1fr);overflow-wrap:anywhere;margin-bottom:1rem"
		>
			{#each facts as [label, value] (label)}
				{#if value}
					<dt>{label}</dt>
					<dd>{value}</dd>
				{/if}
			{/each}
			{#if info.used !== undefined}
				<dt>Context</dt>
				<dd>
					{info.used.toLocaleString()}
					{#if info.window}
						/ {info.window.toLocaleString()}
					{/if}
					tokens
					{#if info.percent !== undefined}
						({info.percent}%)
					{/if}
					{#if info.estimated}
						· estimated after compaction
					{/if}
				</dd>
			{/if}
			{#if info.timestamp !== undefined}
				<dt>Snapshot</dt>
				<dd>{new Date(info.timestamp).toLocaleString()}</dd>
			{/if}
		</dl>
		{@render prompt('First user prompt', info.prompt, info.truncated)}
		{#if info.system_preview}
			{@render prompt(
				'Initial system prompt preview',
				info.system_preview,
			)}
		{/if}
	</Card.Root>
{:else}
	<p class="muted">Session context unavailable.</p>
{/if}
