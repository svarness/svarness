<script lang="ts">
	import type { Settings } from '@svarness/app/settings/settings.svelte';
	import type { Conversation } from '@svarness/core';
	import { splash_facts, type Theme } from '@svarness/presentation';
	import Messages from '@svarness/ui/messages.svelte';
	import Splash from '@svarness/ui/splash.svelte';
	import type { ComponentProps } from 'svelte';
	import { use_chat_width } from '../dimensions.ts';
	import { version } from '../version.ts';

	let {
		chat,
		start,
		theme,
		welcome,
		folds_open,
		settings,
		reply_actions,
	}: {
		chat: Conversation;
		start: number;
		theme: Theme;
		welcome?: string;
		folds_open: boolean | undefined;
		settings: Pick<
			Settings,
			'activity_display' | 'diff_lines' | 'splash' | 'project'
		>;
		reply_actions?: ComponentProps<typeof Messages>['reply_actions'];
	} = $props();

	const chat_width = use_chat_width();
	const width = $derived(chat_width());
	const max_lines = $derived(Number(settings.diff_lines) || Infinity);

	const facts = $derived(
		splash_facts({
			version,
			node: process.versions.node,
			workspace: settings.project,
		}),
	);
</script>

<Messages
	messages={chat.display_messages}
	{start}
	replying={chat.phase === 'replying'}
	{theme}
	{width}
	{max_lines}
	{welcome}
	compact={settings.activity_display === 'compact'}
	{folds_open}
	onpin={(id) => chat.pin(id)}
	{reply_actions}
>
	{#snippet empty()}
		{#if settings.splash !== 'off'}
			<Splash
				{theme}
				{width}
				{facts}
				animate={settings.splash === 'on'}
			/>
		{/if}
	{/snippet}
</Messages>
