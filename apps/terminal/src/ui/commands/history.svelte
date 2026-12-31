<script lang="ts">
	import { commands_summary } from '@svarness/core';
	import type { CommandRun } from '@svarness/domain';
	import {
		command_one_line,
		command_outcome,
		command_tone,
		type ThemeColors,
	} from '@svarness/presentation';
	import { Text } from '../../primitives/index.ts';
	import ActivityRow from '../activity-row.svelte';

	let {
		commands,
		theme,
	}: {
		commands: readonly CommandRun[];
		theme: ThemeColors;
	} = $props();
</script>

<ActivityRow
	item="sent_commands"
	summary={commands_summary(commands)}
	{theme}
	tone="muted"
>
	{#each commands as run, i (i)}
		<Text
			fg={theme[command_tone(run)]}
			content={`${command_one_line(run.command)} - ${command_outcome(run)}`}
		/>
	{/each}
</ActivityRow>
