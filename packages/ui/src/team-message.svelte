<script lang="ts">
	import { commands_summary } from '@svarness/core';
	import type { CommandRun } from '@svarness/domain';
	import {
		mention_parts,
		team_message_changes,
		team_message_title,
		type CodeColors,
		type TeamMessage,
	} from '@svarness/presentation';
	import type { Snippet } from 'svelte';
	import ActivityRow from './activity-row.svelte';
	import CommandHistory from './commands/history.svelte';
	import { get_primitives } from './primitives.ts';

	let {
		message,
		commands = [],
		theme,
		body,
	}: {
		message: TeamMessage;
		commands?: readonly CommandRun[];
		theme: CodeColors;
		body: Snippet<[string]>;
	} = $props();

	const { Span, text_width } = get_primitives();

	const initially_open = $derived(
		message.kind === 'peer'
			? (message.expanded ?? false)
			: message.kind === 'question' || message.kind === 'message',
	);

	const summary = $derived.by(() => {
		const title = team_message_title(message, text_width);

		const details = [
			commands_summary(commands),
			team_message_changes(message),
		]
			.filter(Boolean)
			.join(', ');

		return details ? title + ': ' + details : title;
	});
</script>

{#snippet peer_label()}
	{#each mention_parts(summary) as part, i (i)}
		<Span
			fg={
				part.path ? theme.user : i === 0 ? theme.accent : theme.muted
			}
			bold={!!part.path || i === 0}
		>
			{part.text}
		</Span>
	{/each}
{/snippet}

<ActivityRow
	item="team_message"
	label={
		message.kind === 'peer' && !message.heading
			? peer_label
			: undefined
	}
	{summary}
	{theme}
	open={initially_open}
>
	{@render body(message.body)}
	{#if commands.length}
		<CommandHistory {commands} {theme} />
	{/if}
</ActivityRow>
