<script lang="ts">
	import { prepare_view, type JsonValue } from '@svarness/domain';
	import type { Theme } from '@svarness/presentation';
	import { set_block_theme } from '../../ui/context.ts';
	import ViewRender from '../../ui/view/render.svelte';

	let {
		shown,
		theme,
	}: {
		shown: { data: JsonValue };
		theme: Theme;
	} = $props();

	set_block_theme(() => theme);

	const prepared = $derived(prepare_view(shown.data));
</script>

{#if prepared.ok}
	<ViewRender node={prepared.node} cut={prepared.cut} />
{/if}
