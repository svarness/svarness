<script lang="ts">
	import Badge from '#lib/components/ui/badge/badge.svelte';
	import Button from '#lib/components/ui/button/button.svelte';
	import Kbd from '#lib/components/ui/kbd/kbd.svelte';
	import {
		parse_observability_route,
		parse_trace_route,
		pause_text,
		resume_text,
		trace_hash,
		trace_live_text,
		trace_paused_text,
	} from '@svarness/presentation';
	import { onMount, tick } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { typing_in_field } from '../client/browser.ts';
	import Reports from '../client/observability/page.svelte';
	import NavLink from '../client/primitives/nav-link.svelte';
	import TracePage from '../client/trace/page.svelte';
	import CommandPalette from './command-palette.svelte';

	let trace_page = $state<TracePage>();
	let hash = $state(location.hash);
	let revision = $state(0);
	let paused = $state(false);
	let connected = $state(false);
	let now = $state(Date.now());
	const route = $derived(parse_trace_route(hash));

	const where = $derived(
		parse_observability_route(route ? '' : hash),
	);

	onMount(() => {
		const stream = new EventSource('/events');
		stream.onmessage = () => {
			connected = true;

			if (!paused) {
				now = Date.now();
				revision++;
			}
		};

		stream.onerror = () => {
			connected = false;
		};

		const clock = setInterval(() => {
			if (connected && !paused && route) now = Date.now();
		}, 1000);

		return () => {
			clearInterval(clock);
			stream.close();
		};
	});

	function navigate() {
		const next = parse_trace_route(location.hash);
		const after = parse_observability_route(location.hash);

		const changed =
			route || next
				? !route || !next || route.session !== next.session
				: where.view !== after.view || where.range !== after.range;

		if (
			!changed ||
			!document.startViewTransition ||
			prefersReducedMotion.current ||
			document.documentElement.hasAttribute('data-reduced-motion')
		) {
			hash = location.hash;

			return;
		}

		const transition = document.startViewTransition(async () => {
			hash = location.hash;
			await tick();
		});

		transition.ready.catch(() => {});
	}

	function toggle() {
		paused = !paused;

		if (!paused) {
			now = Date.now();
			revision++;
		}
	}

	function shortcut(event: KeyboardEvent) {
		if (event.key !== 'p' || typing_in_field(event)) return;
		toggle();
	}
</script>

<svelte:head>
	<title>Observability · svarness</title>
</svelte:head>
<svelte:window onhashchange={navigate} onkeydown={shortcut} />
<div class="dashboard">
	<header class="status">
		<strong class="brand">svarness</strong>
		<NavLink
			href="#/observability"
			aria-current={!route ? 'page' : undefined}
		>
			Observability
		</NavLink>
		<NavLink
			href={trace_hash({})}
			aria-current={route && !route.session ? 'page' : undefined}
		>
			Current session
		</NavLink>
		<span class="spacer"></span>
		<CommandPalette
			{where}
			{route}
			{paused}
			ontoggle={toggle}
			actions={trace_page?.commands() ?? []}
		/>
		<Badge
			role="status"
			variant={connected && !paused ? 'success' : 'warning'}
		>
			{#if !connected}
				Reconnecting…
			{:else}
				{paused ? trace_paused_text : trace_live_text}
			{/if}
		</Badge>
		<Button
			onclick={toggle}
			aria-keyshortcuts="p"
			aria-pressed={paused}
		>
			{paused ? resume_text : pause_text}
			<Kbd>p</Kbd>
		</Button>
	</header>
	{#if route}
		{#key route.session}
			<TracePage
				bind:this={trace_page}
				{route}
				{now}
				{revision}
				{paused}
			/>
		{/key}
	{:else}
		<Reports {where} {revision} />
	{/if}
</div>
