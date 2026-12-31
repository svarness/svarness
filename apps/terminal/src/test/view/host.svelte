<script lang="ts">
	import { prepare_view, type JsonValue } from '@svarness/domain';
	import type { Theme } from '@svarness/presentation';
	import { set_block_theme, set_primitives } from '@svarness/ui';
	import ViewRender from '@svarness/ui/view-render.svelte';
	import { terminal_primitives } from '../../primitives/index.ts';

	let {
		shown,
		theme,
	}: {
		shown: { data: JsonValue };
		theme: Theme;
	} = $props();

	set_primitives(terminal_primitives());
	set_block_theme(() => theme);

	const prepared = $derived(prepare_view(shown.data));
</script>

{#if prepared.ok}
	<ViewRender node={prepared.node} cut={prepared.cut} />
{/if}
