<script lang="ts">
	import {
		chip_line,
		type Attachment,
	} from '@svarness/app/composer/attachments';
	import { string_width } from '@svarness/app/string-width';
	import type { Conversation } from '@svarness/core';
	import {
		clip_line,
		queue_rows,
		type MentionTarget,
		type Theme,
	} from '@svarness/presentation';
	import { get_primitives } from '@svarness/ui';
	import MentionSummary from '@svarness/ui/mention-summary.svelte';
	import QueueList from '@svarness/ui/queue-list.svelte';
	import { use_dimensions } from '../dimensions.ts';

	let {
		theme,
		error,
		chips,
		draft,
		address,
		chat,
		onedit,
		onremove,
	}: {
		draft: string;
		address?: MentionTarget;
		theme: Theme;
		error: string;
		chips: readonly Attachment[];
		chat?: Conversation;
		onedit: (id: number) => void;
		onremove: (id: number) => void;
	} = $props();

	const dimensions = use_dimensions();
	const { Box, Image, Text, show_images } = get_primitives();
	const room = $derived(dimensions.width - 4);

	const layout = $derived.by(() => {
		const items = chips.map((chip) => ({
			chip,
			label: chip_line(chip),
		}));

		const longest = Math.max(
			0,
			...items.map(({ label }) => string_width(label)),
		);

		// Reserve two cells for a thumbnail and a gap on either side.
		const columns = Math.max(
			1,
			Math.min(chips.length, Math.floor(room / (longest + 4))),
		);

		const rows = [];

		for (let i = 0; i < items.length; i += columns)
			rows.push(items.slice(i, i + columns));

		const width = Math.min(
			10,
			Math.floor(room / columns) - longest - 2,
		);

		const height = Math.max(
			1,
			Math.min(4, Math.floor(dimensions.height / 6 / rows.length)),
		);

		return { rows, width, height };
	});
</script>

{#if address}
	<Text
		fg={theme.accent}
		content={clip_line(
			`To ${address.kind}: ${address.name} • ${address.detail}`,
			dimensions.width - 6,
			string_width,
		)}
	/>
{/if}
{#if draft}
	<MentionSummary {draft} width={dimensions.width} {theme} />
{/if}
{#if error}<Text fg={theme.danger} content={error} />{/if}
{#if chat}
	<QueueList
		items={queue_rows(chat.queue.items)}
		onsend={
			chat.phase === 'replying' ? () => chat?.send_now() : undefined
		}
		{theme}
		width={dimensions.width}
		{onedit}
		{onremove}
	/>
{/if}
{#each layout.rows as row, i (i)}
	<Box flexDirection="row" alignItems="center" gap={1} flexShrink={0}>
		{#each row as { chip, label } (chip.token)}
			{#if layout.width > 0 && show_images('composer')}
				<Image
					source={{ data: chip.data }}
					alt=""
					area="composer"
					width={layout.width}
					maxHeight={layout.height}
				/>
			{/if}
			<Text
				fg={theme.accent}
				content={clip_line(label, room, string_width)}
			/>
		{/each}
	</Box>
{/each}
