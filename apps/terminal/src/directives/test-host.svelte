<script lang="ts">
	import type { MarkdownNode } from '@svarness/markdown';
	import type { Theme } from '@svarness/presentation';
	import { untrack } from 'svelte';
	import {
		set_directive_data,
		set_reply_parts,
		type DirectiveData,
		type ReplyParts,
	} from '../ui/context.ts';
	import { set_fold_state } from '../ui/folds.ts';
	import Markdown from '../ui/markdown.svelte';

	let {
		node,
		theme,
		streaming = false,
		data = {},
		parts,
	}: {
		node: MarkdownNode;
		theme: Theme;
		streaming?: boolean;
		data?: DirectiveData;
		parts?: ReplyParts;
	} = $props();

	untrack(() => {
		set_directive_data(data);
		set_fold_state({ all: () => undefined, compact: () => false });

		if (parts) set_reply_parts(parts);
	});
</script>

<Markdown {node} {theme} {streaming} />
