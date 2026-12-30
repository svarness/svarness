<script lang="ts">
	import { chip_label, composer_command } from '@svarness/core';
	import type { ChatMessage } from '@svarness/domain';
	import {
		newest_run,
		status_badge,
		usage_line,
		user_message_parts,
		worked_text,
		type CodeColors,
	} from '@svarness/presentation';
	import type { Snippet } from 'svelte';
	import CommandHistory from './commands/history.svelte';
	import CompactionCard from './compaction-card.svelte';
	import { set_fold_state } from './folds.ts';
	import {
		bordered_frame,
		get_primitives,
		prompt_id,
	} from './primitives.ts';
	import Reply from './reply/content.svelte';
	import TeamMessage from './team-message.svelte';
	import UserText from './user-text.svelte';

	let {
		messages,
		start = 0,
		replying,
		theme,
		width,
		max_lines,
		welcome,
		folds_open,
		compact = true,
		onpin = () => {},
		reply_actions,
		empty,
	}: {
		messages: readonly ChatMessage[];
		start?: number;
		replying: boolean;
		theme: CodeColors;
		width: number;
		max_lines: number;
		welcome?: string;
		folds_open: boolean | undefined;
		compact?: boolean;
		onpin?: (id: number) => void;
		reply_actions?: (
			message: ChatMessage,
		) => readonly { label: string; badge?: boolean; click(): void }[];
		empty?: Snippet;
	} = $props();

	const { Box, Image, Text } = get_primitives();

	const open = $derived(folds_open ?? false);

	set_fold_state({ all: () => folds_open, compact: () => compact });

	const latest = $derived(newest_run(messages));

	const active = $derived(
		replying
			? messages.findLast((m) => m.role === 'assistant')
			: undefined,
	);
</script>

{#snippet body(text: string)}
	<UserText {text} {theme} {max_lines} width={width - 3} />
{/snippet}

{#each
	start ? messages.slice(start) : messages as message, i (message)
}
	{const streaming = $derived(message === active)}
	{#if message.compaction}
		<CompactionCard compaction={message.compaction} {theme} {width} />
	{/if}
	{#if message.role === 'user' && !composer_command(message)}
		<Box
			id={prompt_id(start + i)}
			marginTop={1}
			{...bordered_frame(theme.user, theme)}
		>
			{#each
				user_message_parts(message) as {
					text,
					team,
					commands,
				}, index (index)
			}
				{#if team}
					<TeamMessage message={team} {commands} {theme} {body} />
				{:else}
					{@render body(text)}
					{#if commands?.length}
						<CommandHistory {commands} {theme} />
					{/if}
				{/if}
			{/each}
			{#each message.images ?? [] as image, n (n)}
				<Text fg={theme.muted} content={chip_label(n, image.name)} />
				{#if !image.omitted && image.data}
					<Image
						source={{ data: image.data }}
						alt=""
						area="transcript"
						width={Math.min(32, width - 3)}
						maxHeight={8}
					/>
				{/if}
			{/each}
		</Box>
	{:else if
		message.text ||
		message.reads?.length ||
		(open && message.thinking?.text.trim())
	}
		<Reply
			{message}
			{latest}
			{streaming}
			{theme}
			{max_lines}
			{onpin}
		/>
		{#if !streaming && reply_actions && message.role === 'assistant'}
			{const actions = $derived(reply_actions(message))}
			{#if actions.length}
				<Box
					flexDirection="row"
					marginTop={actions.some((action) => action.badge) ? 1 : 0}
					gap={2}
					flexShrink={0}
				>
					{#each actions as action, index (index)}
						{#if action.badge}
							{let hovered = $state(false)}
							{const badge = $derived(
								status_badge(
									action.label,
									'info',
									theme,
									hovered ? 'padded' : 'soft',
								),
							)}
							<Text
								pre
								{...badge.style}
								bold
								content={badge.text}
								onhover={(over) => (hovered = over)}
								onclick={action.click}
							/>
						{:else}
							<Text
								fg={theme.accent}
								content={action.label}
								onclick={action.click}
							/>
						{/if}
					{/each}
				</Box>
			{/if}
		{/if}
	{/if}
	{#if !streaming && message.telemetry}
		<Text
			pre
			wrap
			fg={theme.muted}
			content={
				open
					? usage_line(message.telemetry)
					: worked_text(message.telemetry)
			}
		/>
	{/if}
{:else}
	{@render empty?.()}
	{#if welcome}
		<Reply
			message={{ role: 'assistant', text: welcome }}
			streaming={false}
			{theme}
		/>
	{/if}
{/each}
