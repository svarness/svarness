<script lang="ts">
	import {
		composer_git,
		git_border,
	} from '@svarness/app/composer/git';
	import type { Settings } from '@svarness/app/settings/settings.svelte';
	import {
		border_label,
		name_label,
		type jump_hint,
	} from '@svarness/app/status';
	import { use_dimensions } from '../dimensions.ts';
	import BorderLabel from '../primitives/border-label.svelte';

	let {
		name,
		jump,
		tinted,
		title,
		workspace,
		view_branch,
		settings,
	}: {
		name: string;
		jump: ReturnType<typeof jump_hint>;
		tinted: boolean;
		title: string;
		workspace?: string;
		view_branch?: string;
		settings: Pick<
			Settings,
			'active_theme' | 'git_status' | 'git_diff'
		>;
	} = $props();

	const dimensions = use_dimensions();
	const theme = $derived(settings.active_theme);
	const status = $derived(settings.git_status !== 'off');
	const diff = $derived(settings.git_diff !== 'off');
	const checkout = $derived(composer_git(workspace, status, diff));

	const summary = $derived(
		view_branch ? { branch: view_branch } : checkout(),
	);

	const parts = $derived(
		summary ? git_border(summary, settings, dimensions.width) : [],
	);
</script>

{#if jump}
	<BorderLabel
		position={{ left: jump.left }}
		content={jump.text}
		fg={theme.muted}
	/>
{/if}
<BorderLabel
	position="top-right"
	content={
		jump
			? border_label(name, jump.room)
			: name_label(name, title, dimensions.width)
	}
	fg={tinted ? theme.background : theme.muted}
	bg={tinted ? theme.accent : undefined}
/>
<BorderLabel
	position="bottom-left"
	content={parts.map(({ text, tone }) => ({ text, fg: theme[tone] }))}
/>
