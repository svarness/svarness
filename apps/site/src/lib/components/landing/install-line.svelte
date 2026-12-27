<script lang="ts">
	import { launch_command } from '#lib/messaging.ts';
	import { package_manager } from '#lib/package-manager.svelte.ts';
	import CopyButton from '../copy-button.svelte';

	let {
		description,
		args = '',
	}: { description: string; args?: string } = $props();

	const command = $derived(
		launch_command(package_manager.current, args),
	);
</script>

<div class="font-mono">
	<p
		class="mb-1 text-[0.9375rem] text-(--syntax-comment) [font-style:var(--syntax-comment-style)]"
	>
		<span aria-hidden="true" class="me-[1ch]">#</span>{description}
	</p>
	<div
		class="flex min-h-12 items-center gap-3 border-b pb-1 text-[clamp(0.9375rem,1.35vw,1.125rem)]"
	>
		<span class="text-link" aria-hidden="true">$</span>
		<code class="flex-1 text-[1em] wrap-anywhere">
			{#each command.split(' ') as word, index (index)}
				<span
					class={
						[
							'font-(--syntax-function-weight) text-(--syntax-function)',
							'text-foreground',
							'text-(--syntax-keyword)',
						][index]
					}
				>
					{index ? ` ${word}` : word}
				</span>
			{/each}
		</code>
		<CopyButton value={command} />
	</div>
</div>
