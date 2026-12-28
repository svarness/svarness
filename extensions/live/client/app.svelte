<script lang="ts">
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

<main>
	<header>
		<h1>
			<svg
				aria-hidden="true"
				viewBox="0 0 28 28"
				fill="none"
				stroke="currentColor"
				stroke-width="3"
				stroke-linecap="round"
			>
				<path d="M3 12v4m5.5-9v14M14 3v22m5.5-16v10M25 12v4" />
			</svg>
			Svarness Live
		</h1>
		<span class="model">GPT-Live-1.2</span>
	</header>

	<section aria-label="Voice call" class="call">
		<div class="bar">
			<h2 aria-live="polite" class={{ live }}>
				{token ? (call?.phase ?? 'Ready to call') : 'Link required'}
			</h2>
			{#if live && call}
				<span role="status">
					{call.muted || call.mute_request ? 'Mic muted' : 'Mic on'} ·
					{call.display ? 'Sharing display' : 'Display off'}
				</span>
			{/if}
		</div>
		{#if !token}
			<p role="alert">Open the private Live link from Svarness.</p>
		{:else if !call || call.phase === 'Ended'}
			<p>
				OpenAI bills for the call and receives your microphone audio
				and any display you choose to share. GPT-Live can ask Svarness
				agents to work in this workspace.
			</p>
			<button class="primary" onclick={start}>Start call</button>
		{:else}
			<div class="controls">
				{#if live}
					<button
						disabled={!!call.mute_request}
						onclick={() => call?.toggle_mute()}
					>
						{call.muted ? 'Unmute' : 'Mute'}
					</button>
					<button
						disabled={!call.can_share || call.choosing}
						onclick={() => call?.toggle_display()}
					>
						{call.display ? 'Stop sharing' : 'Share display'}
					</button>
				{/if}
				<button
					class="end"
					disabled={call.phase === 'Ending'}
					onclick={() => call?.end()}
				>
					{call.phase === 'Connecting' ? 'Cancel' : 'End call'}
				</button>
			</div>
			{#if live && !call.can_share}
				<p>Display sharing is unavailable for this call.</p>
			{:else if call.display}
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
			<p class="agent" role="status">{call.agent}</p>
		{/if}
	</section>

	<section aria-labelledby="transcript">
		<div class="bar">
			<h2 id="transcript">Transcript</h2>
			{#if !following}
				<button class="latest" onclick={latest}>
					Jump to latest ↓
				</button>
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
					{live
						? 'Listening for speech…'
						: 'Both sides of the conversation will appear here.'}
				</p>
			{/each}
		</div>
	</section>
</main>
