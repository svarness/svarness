<script lang="ts">
	import {
		clip_text,
		type queue_rows,
		type ThemeColors,
	} from '@svarness/presentation';
	import { get_primitives } from './primitives.ts';

	let {
		items,
		theme,
		width,
		onsend,
		onedit,
		onremove,
	}: {
		items: ReturnType<typeof queue_rows>;
		theme: ThemeColors;
		width: number;
		onsend?: () => void;
		onedit: (id: number) => void;
		onremove: (id: number) => void;
	} = $props();

	const { Box, Text, text_width } = get_primitives();
</script>

{#if items.length}
	<Box flexShrink={0}>
		<Box flexDirection="row" gap={2}>
			<Text
				fg={theme.accent}
				bold
				content={`Queued: ${items.length}`}
			/>
			{#if onsend}
				<Text
					fg={theme.accent}
					onclick={onsend}
					content="[Send now]"
				/>
			{/if}
			{#if items.some((item) => item.recallable)}
				<Text fg={theme.muted} content="↑ edit" />
			{/if}
		</Box>
		{#each items as item, i (item.id)}
			{const prefix = $derived(
				item.kind === 'steer' ? 'Next step' : `${i + 1}.`,
			)}
			{const images = $derived(
				item.images
					? ` [${item.images} image${item.images === 1 ? '' : 's'}]`
					: '',
			)}
			<Box flexDirection="row" flexShrink={0} gap={1}>
				<Text fg={theme.muted} content={prefix} />
				<Text
					fg={theme.text}
					onclick={() => onedit(item.id)}
					content={
						clip_text(
							item.text,
							Math.max(1, width - prefix.length - images.length - 7),
							text_width,
						) + images
					}
				/>
				<Text
					fg={theme.danger}
					onclick={() => onremove(item.id)}
					content="×"
				/>
			</Box>
		{/each}
	</Box>
{/if}
