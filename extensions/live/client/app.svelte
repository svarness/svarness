<script lang="ts">
	import Badge from '#lib/components/ui/badge/badge.svelte';
	import Button from '#lib/components/ui/button/button.svelte';
	import Card from '#lib/components/ui/card/card.svelte';
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import AudioLines from '@lucide/svelte/icons/audio-lines';
	import Mic from '@lucide/svelte/icons/mic';
	import MicOff from '@lucide/svelte/icons/mic-off';
	import Phone from '@lucide/svelte/icons/phone';
	import PhoneOff from '@lucide/svelte/icons/phone-off';
	import ScreenShare from '@lucide/svelte/icons/screen-share';
	import ScreenShareOff from '@lucide/svelte/icons/screen-share-off';
	import { onMount } from 'svelte';
	import { Call } from './call.svelte.ts';

	let { token }: { token: string | null } = $props();
	let call = $state<Call>();
	let audio: HTMLAudioElement;
	let log: HTMLDivElement;
	let following = $state(true);
	const live = $derived(call?.phase === 'Live');

	function start() {
		if (!token) return;
		following = true;
		call = new Call(audio);
		void call.start(token);
	}

	function latest() {
		log.scrollTop = log.scrollHeight;
		following = true;
	}

	onMount(() => {
		const shutdown = () => call?.close();
		window.addEventListener('pagehide', shutdown);

		const observer = new MutationObserver(() => {
			if (following) latest();
		});

		observer.observe(log, {
			childList: true,
			subtree: true,
			characterData: true,
		});

		return () => {
			observer.disconnect();
			window.removeEventListener('pagehide', shutdown);
			shutdown();
		};
	});
</script>

<header class="status">
	<strong class="brand">svarness</strong>
	<h1>Live</h1>
	<span class="model">GPT-Live-1.2</span>
	<Badge role="status" variant={live ? 'success' : 'default'}>
		{token ? (call?.phase ?? 'Ready to call') : 'Link required'}
	</Badge>
</header>

<main>
	<Card class="grid gap-3" role="region" aria-labelledby="voice">
		<div class="bar">
			<h2 id="voice">Voice call</h2>
			{#if live && call}
				<span role="status" class="text-muted-foreground">
					{call.muted || call.mute_request ? 'Mic muted' : 'Mic on'} ·
					{call.display ? call.mode : 'Display off'}
				</span>
			{:else if token && (!call || call.phase === 'Ended')}
				<Button onclick={start} class="text-primary">
					<Phone aria-hidden="true" /> Start call
				</Button>
			{/if}
		</div>
		{#if !token}
			<p role="alert">Run /live in Svarness to open a new link.</p>
		{:else if !call || call.phase === 'Ended'}
			<p class="text-muted-foreground">
				OpenAI bills for the call and receives your microphone audio
				and any display you choose to share. GPT-Live can ask Svarness
				agents to work in this workspace.
			</p>
		{:else}
			<div class="controls">
				{#if live}
					<Button
						disabled={!!call.mute_request}
						onclick={() => call?.toggle_mute()}
					>
						{#if call.muted}
							<Mic aria-hidden="true" /> Unmute
						{:else}
							<MicOff aria-hidden="true" /> Mute
						{/if}
					</Button>
					<Button
						disabled={!call.can_share || call.choosing}
						onclick={() => call?.toggle_display()}
					>
						{#if call.display}
							<ScreenShareOff aria-hidden="true" /> Stop sharing
						{:else}
							<ScreenShare aria-hidden="true" /> Share display
						{/if}
					</Button>
					{#if call.display}
						{#if call.mode === 'View only'}
							<Button
								disabled={call.choosing}
								onclick={() => call?.allow_control(token)}
							>
								Allow control
							</Button>
						{:else}
							<Button onclick={() => call?.view_only()}>
								View only
							</Button>
						{/if}
					{/if}
				{/if}
				<Button
					class="ms-auto text-destructive"
					disabled={call.phase === 'Ending'}
					onclick={() => call?.end()}
				>
					<PhoneOff aria-hidden="true" />
					{call.phase === 'Connecting' ? 'Cancel' : 'End call'}
				</Button>
			</div>
			{#if live && !call.can_share}
				<p>Display sharing is unavailable for this call.</p>
			{:else if call.display}
				<p>
					Control lets the agent see and interact with the desktop
					beyond the shared window.
				</p>
				<video
					muted
					autoplay
					playsinline
					aria-label="Shared display preview"
					{@attach (video) => {
						video.srcObject = call?.display ?? null;
					}}
				></video>
			{/if}
		{/if}
		{#if call?.notice}<p role="alert">{call.notice}</p>{/if}
		{#if call?.play_blocked}
			<p role="alert">Press play to hear GPT-Live.</p>
		{/if}
		<audio
			bind:this={audio}
			controls
			hidden={!call?.play_blocked}
			aria-label="GPT-Live audio"
		></audio>
		{#if call?.agent}
			<p class="text-primary" role="status">{call.agent}</p>
		{/if}
	</Card>

	<Card role="region" aria-labelledby="transcript">
		<div class="bar">
			<h2 id="transcript">Transcript</h2>
			{#if !following}
				<Button variant="ghost" onclick={latest}>
					Jump to latest <ArrowDown aria-hidden="true" />
				</Button>
			{/if}
		</div>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users can scroll through the transcript.) -->
		<div
			class="log"
			bind:this={log}
			role="log"
			aria-labelledby="transcript"
			tabindex="0"
			onscroll={() =>
				(following =
					log.scrollHeight - log.clientHeight - log.scrollTop < 32)
			}
		>
			{#each call?.lines ?? [] as line (line)}
				<p>
					<strong class={{ user: line.speaker === 'You' }}>
						{line.speaker}
					</strong>
					<span>{line.parts.map((part) => part.text).join('')}</span>
				</p>
			{:else}
				<p class="empty">
					<AudioLines aria-hidden="true" />
					{live
						? 'Listening for speech…'
						: 'Both sides of the conversation will appear here.'}
				</p>
			{/each}
		</div>
	</Card>
</main>
