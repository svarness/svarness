<script lang="ts">
	import * as Breadcrumb from '#lib/components/ui/breadcrumb/index.ts';
	import Button from '#lib/components/ui/button/button.svelte';
	import Copy from '@lucide/svelte/icons/copy';
	import type { DashboardContext } from '@svarness/domain';
	import { trace_title_text } from '@svarness/presentation';
	import Tooltips from '../tooltips.svelte';

	let {
		id,
		workspace,
		info,
	}: {
		info?: DashboardContext;
		id?: string;
		workspace?: string | null;
	} = $props();

	let copied = $state(false);

	async function copy_id() {
		if (!id) return;

		try {
			await navigator.clipboard.writeText(id);
			copied = true;
		} catch {
			copied = false;
		}
	}
</script>

<header class="session-heading">
	<Breadcrumb.Root aria-label="Breadcrumb">
		<Breadcrumb.List>
			<Breadcrumb.Item>
				<Breadcrumb.Link href="#/observability">
					Observability
				</Breadcrumb.Link>
			</Breadcrumb.Item>
			<Breadcrumb.Separator />
			<Breadcrumb.Item>
				<Breadcrumb.Link href="#/observability/sessions">
					Sessions
				</Breadcrumb.Link>
			</Breadcrumb.Item>
			<Breadcrumb.Separator />
			<Breadcrumb.Item>
				<Breadcrumb.Page>{trace_title_text}</Breadcrumb.Page>
			</Breadcrumb.Item>
		</Breadcrumb.List>
	</Breadcrumb.Root>
	<h1>
		{info?.title || trace_title_text}
		{#if id}
			{const session_id = $derived(id)}
			<Tooltips>
				{#snippet children(Trigger)}
					<Trigger
						payload={session_id}
						aria-label="Copy session ID"
						aria-keyshortcuts="Enter"
						onclick={copy_id}
						onblur={() => (copied = false)}
					>
						{#snippet child({ props })}
							<Button {...props}>
								<small>
									{#if copied}
										Copied
									{:else}
										{session_id.slice(0, 8)} <Copy />
									{/if}
								</small>
							</Button>
						{/snippet}
					</Trigger>
				{/snippet}
			</Tooltips>
		{/if}
	</h1>
	{#if workspace}<small>{workspace}</small>{/if}
	{#if info?.model}
		<small>{workspace ? ' · ' : ''}{info.model}</small>
	{/if}
	{#if info?.used !== undefined}
		<div class="muted">
			Context: {info.used.toLocaleString()}
			{#if info.window}/ {info.window.toLocaleString()}{/if}
			{#if info.percent !== undefined}
				({info.percent.toFixed(1)}%)
			{/if}
			{#if info.estimated}· estimated{/if}
			{#if info.timestamp}
				· {new Date(info.timestamp).toLocaleString()}
			{/if}
		</div>
	{/if}
</header>
