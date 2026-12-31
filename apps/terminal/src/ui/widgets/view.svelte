<script lang="ts">
	import type { DirectiveArgs } from '@svarness/directives';
	import type { CodeColors } from '@svarness/presentation';
	import { reply_parts } from '../reply/parts.ts';
	import WidgetBox from './box.svelte';

	let { args, theme }: { args: DirectiveArgs; theme: CodeColors } =
		$props();

	const parts = reply_parts();
	const widget = $derived(parts?.widget(Number(args.id)));
</script>

{#if widget}
	<WidgetBox {widget} {theme} onpin={() => parts?.pin(widget.id)} />
{/if}
