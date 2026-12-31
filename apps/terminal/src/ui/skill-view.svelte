<script lang="ts">
	import type { DirectiveArgs } from '@svarness/directives';
	import {
		skill_loaded_text,
		type ThemeColors,
	} from '@svarness/presentation';
	import { Span } from '../primitives/index.ts';
	import ActivityRow from './activity-row.svelte';

	let { args, theme }: { args: DirectiveArgs; theme: ThemeColors } =
		$props();
</script>

<ActivityRow item="skill" {theme}>
	{#snippet label()}
		<Span bold>{skill_loaded_text}</Span>
		<Span fg={theme.muted}>{String(args.name ?? '')}</Span>
	{/snippet}
</ActivityRow>
