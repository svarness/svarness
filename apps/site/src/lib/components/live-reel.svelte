<script lang="ts">
	import { doc_path } from '#lib/docs/links.ts';
	import { landing_copy } from '#lib/messaging.ts';
	import {
		frames,
		reel_page,
		reel_still,
		tall_below_px,
		type ReelControl,
		type ReelStatus,
		type Shape,
	} from '#lib/reels.ts';
	import { current_theme, default_theme } from '#lib/themes.ts';
	import { afterNavigate } from '$app/navigation';
	import { onMount } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { fade } from 'svelte/transition';
	import Icon from './icon.svelte';
	import SelectionPill from './landing/selection-pill.svelte';
	import Button from './ui/button/button.svelte';
	import * as Tabs from './ui/tabs/index.ts';

	const { home_demos: demos, reel_controls: controls } = landing_copy;
	let selected = $state(0);
	const scene = $derived(demos[selected] ?? demos[0]);

	let theme = $state(default_theme);
	let available = $state(0);
	let width = $state(0);
	let near = $state(false);
	let chosen = $state<'play' | 'pause' | null>(null);
	let replay = $state(0);
	let painted = $state<HTMLIFrameElement>();
	let failed = $state('');
	let iframe = $state<HTMLIFrameElement>();
	let cover: HTMLCanvasElement;
	let previous = $state.raw<(typeof demos)[number]>();
	const duration = $derived(prefersReducedMotion.current ? 0 : 220);
	let showcase: HTMLElement;
	let fullscreen = $state(false);
	let can_expand = $state(false);

	const shape: Shape = $derived(
		available > 0 && available < tall_below_px ? 'tall' : 'wide',
	);

	const frame = $derived(frames[shape]);
	const src = $derived(reel_page(scene.name, shape, theme));
	const key = $derived(`${src}:${replay}`);
	const ready = $derived(iframe && painted === iframe);

	const wanted = $derived(
		chosen === 'play' ||
			(chosen === null && !prefersReducedMotion.current),
	);

	const live = $derived(
		near &&
			width > 0 &&
			failed !== key &&
			(wanted || chosen === 'pause'),
	);

	const playing = $derived(live && wanted);
	const still = $derived(reel_still(scene.name, shape, theme));
	const caption = $derived(live && previous ? previous : scene);

	function freeze() {
		if (!ready || !duration) return;
		const canvas = iframe?.contentDocument?.querySelector('canvas');
		const context = cover.getContext('2d');

		if (!canvas || !context) return;

		if (
			cover.width !== canvas.width ||
			cover.height !== canvas.height
		) {
			cover.width = canvas.width;
			cover.height = canvas.height;
		}

		context.globalAlpha = 1 - Number(getComputedStyle(cover).opacity);
		context.drawImage(canvas, 0, 0);
		previous = scene;
	}

	function select(name: string) {
		const index = demos.findIndex((demo) => demo.name === name);

		if (index === selected) return;
		freeze();
		failed = '';
		selected = index < 0 ? 0 : index;
		chosen = null;
	}

	afterNavigate(({ to }) => {
		const name = to?.url.searchParams.get('demo');

		if (name) select(name);
	});

	function playback() {
		const message: ReelControl = {
			reel_control: wanted ? 'resume' : 'pause',
		};

		iframe?.contentWindow?.postMessage(message, location.origin);
	}

	function status(event: MessageEvent<ReelStatus | null>) {
		if (
			event.origin !== location.origin ||
			event.source !== iframe?.contentWindow
		)
			return;

		if (event.data?.reel_status === 'ready') {
			painted = iframe;
			previous = undefined;
			playback();
		} else if (event.data?.reel_status === 'failed') {
			failed = key;
			previous = undefined;
		}
	}

	function toggle() {
		chosen = playing ? 'pause' : 'play';
		failed = '';
		playback();
	}

	function restart() {
		freeze();
		chosen = 'play';
		replay++;
	}

	function watch_view(box: HTMLElement) {
		const observer = new IntersectionObserver(([entry]) => {
			near = entry?.isIntersecting ?? false;

			if (!near) {
				painted = undefined;
				previous = undefined;
			}
		});

		observer.observe(box);

		return () => observer.disconnect();
	}

	onMount(() => {
		can_expand = document.fullscreenEnabled;
		theme = current_theme();

		const observer = new MutationObserver(
			() => (theme = current_theme()),
		);

		observer.observe(document.documentElement, {
			attributeFilter: ['data-theme'],
		});

		return () => observer.disconnect();
	});

	async function expand() {
		try {
			if (fullscreen) await document.exitFullscreen();
			else await showcase.requestFullscreen();
		} catch {
			can_expand = false;
		}
	}
</script>

<svelte:window onmessage={status} />

<svelte:document
	onfullscreenchange={() =>
		(fullscreen = document.fullscreenElement === showcase)
	}
/>

{#snippet control(
	label: string,
	icon: 'play' | 'pause' | 'replay' | 'shrink' | 'expand',
	action: () => void,
)}
	<Button
		variant="ghost"
		size="icon"
		class="hover:bg-background"
		aria-label={label}
		title={label}
		onclick={action}
	>
		<Icon name={icon} size={20} />
	</Button>
{/snippet}

<figure
	id="showcase"
	bind:this={showcase}
	class={[
		'overflow-hidden bg-background',
		fullscreen ? 'flex flex-col' : 'mb-(--space) rounded-lg border',
	]}
>
	<Tabs.Root value={scene.name} onValueChange={select} class="h-full">
		<div
			class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b bg-card px-4 py-2.5 max-[44rem]:gap-2 max-[44rem]:p-2"
		>
			<Tabs.List
				aria-label={landing_copy.reel_label}
				class="grid auto-cols-fr grid-flow-col gap-(--gap) [--gap:0.25rem] max-md:w-full max-md:[--gap:0.125rem]"
			>
				<SelectionPill
					{selected}
					class="rounded-[0.625rem] bg-background inset-ring-link"
				/>
				{#each demos as demo, index (demo.name)}
					<Tabs.Trigger
						value={demo.name}
						aria-label={demo.label}
						style={`grid-column: ${index + 1}`}
						class="relative row-start-1 hover:bg-transparent aria-selected:border-transparent aria-selected:bg-transparent max-lg:px-1 max-md:px-0 max-md:text-[clamp(0.625rem,2.8vw,0.875rem)]"
					>
						<span class="max-md:hidden">{demo.label}</span>
						<span class="md:hidden">{demo.compact}</span>
					</Tabs.Trigger>
				{/each}
			</Tabs.List>
			<div class="ms-auto flex">
				{@render control(
					playing ? controls.pause : controls.play,
					playing ? 'pause' : 'play',
					toggle,
				)}
				{@render control(controls.replay, 'replay', restart)}
				{#if can_expand}
					{@render control(
						fullscreen ? controls.shrink : controls.expand,
						fullscreen ? 'shrink' : 'expand',
						expand,
					)}
				{/if}
			</div>
		</div>
		<div
			class={
				fullscreen
					? 'grid flex-1 place-items-center @container-size'
					: ''
			}
			bind:clientWidth={available}
			{@attach watch_view}
		>
			<div
				class={[
					'relative aspect-(--ratio) overflow-hidden select-none',
					fullscreen
						? 'w-[min(100cqw,calc(100cqh*var(--ratio)))]'
						: 'w-full',
				]}
				bind:clientWidth={width}
				style:--ratio={frame.width / frame.height}
			>
				{#if still && width > 0 && (!live || (!ready && !previous))}
					<img
						class="pointer-events-none absolute inset-0 size-full"
						src={still}
						alt=""
						width={frame.width}
						height={frame.height}
					/>
				{/if}
				{#each demos as demo (demo.name)}
					<Tabs.Content value={demo.name} class="size-full">
						{#if live && scene.name === demo.name}
							{#key key}
								<iframe
									bind:this={iframe}
									{src}
									title={scene.caption}
									tabindex="-1"
									aria-hidden="true"
									class={[
										'pointer-events-none absolute inset-0 size-full',
										!ready && 'opacity-0',
									]}
									onload={playback}
								></iframe>
							{/key}
						{/if}
					</Tabs.Content>
				{/each}
				<canvas
					bind:this={cover}
					aria-hidden="true"
					class="pointer-events-none absolute inset-0 size-full transition-opacity"
					style:opacity={previous && live ? 1 : 0}
					style:transition-duration={`${previous ? 0 : duration}ms`}
				></canvas>
			</div>
		</div>
	</Tabs.Root>
	<figcaption
		class={[
			'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t px-5 py-4 text-secondary-foreground max-[44rem]:p-3.5',
			fullscreen && 'max-[44rem]:hidden',
		]}
	>
		<div class="grid">
			{#key caption.name}
				<span
					class="col-start-1 row-start-1"
					transition:fade={{ duration }}
				>
					{caption.caption}
					<a href={doc_path(caption.doc)}>{caption.label} docs</a>
				</span>
			{/key}
		</div>
		<small class="font-mono text-[0.8125rem] text-muted-foreground">
			{caption.name === 'workflows'
				? landing_copy.workflow_note
				: landing_copy.reel_note}
		</small>
	</figcaption>
</figure>
