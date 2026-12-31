<script lang="ts">
	import { clip_label } from '@svarness/app/status';
	import { string_width } from '@svarness/app/string-width';
	import type { ChatMessage } from '@svarness/domain';
	import { context_meter } from '@svarness/domain';
	import type { ExtensionFooter } from '@svarness/domain/harness-api';
	import {
		meter_text,
		type KeyHints,
		type Theme,
	} from '@svarness/presentation';
	import { get_primitives } from '@svarness/ui';
	import Hints from '@svarness/ui/key-hints.svelte';
	import { use_dimensions } from './dimensions.ts';
	import Box from './primitives/box.svelte';
	import { terminal_primitives } from './primitives/index.ts';
	import Text from './primitives/text.svelte';

	let {
		theme,
		hint,
		messages,
		item,
		tasks,
		notice,
	}: {
		theme: Theme;
		hint: KeyHints | string;
		messages: readonly ChatMessage[];
		item?: ExtensionFooter;
		tasks?: { label: string; open: () => void };
		notice?: string;
	} = $props();

	get_primitives(terminal_primitives);

	const dimensions = use_dimensions();
	const meter = $derived(context_meter(messages));
	const shown = $derived(meter ? meter_text(meter) : '');

	const room = $derived(
		dimensions.width -
			string_width(shown) -
			(shown ? 5 : 4) -
			(tasks ? string_width(tasks.label) + 3 : 0),
	);

	const status = $derived(!notice && item ? item.text : '');

	const available = $derived(
		room - (status ? string_width(status) + 3 : 0),
	);
</script>

<Box flexDirection="row" height={1} flexShrink={0}>
	<Box flexDirection="row" gap={3} flexGrow={1}>
		{#if tasks}
			<Text
				fg={theme.accent}
				content={tasks.label}
				onclick={tasks.open}
			/>
		{/if}
		{#if status}
			<Text
				fg={theme.accent}
				content={clip_label(status, room)}
				onclick={() => item?.click()}
			/>
		{/if}
		<Hints {theme} hints={notice || hint} width={available} />
	</Box>
	{#if shown}
		<Text
			fg={meter?.warn ? theme.warning : theme.muted}
			content={shown}
		/>
	{/if}
</Box>
