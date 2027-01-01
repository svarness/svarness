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
	import { use_dimensions } from '../dimensions.ts';
	import { Box, Image, Text } from '../primitives/index.ts';
	import { ui_preferences } from '../ui/context.ts';
	import MentionSummary from '../ui/mentions/summary.svelte';
	import QueueList from '../ui/queue-list.svelte';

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
	const { show_images } = ui_preferences();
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
					max_height={layout.height}
				/>
			{/if}
			<Text
				fg={theme.accent}
				content={clip_line(label, room, string_width)}
			/>
		{/each}
	</Box>
{/each}
