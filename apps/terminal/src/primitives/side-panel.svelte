<script lang="ts">
	import { scroll_options } from '@svarness/app/scroll-bar';
	import {
		hint_text,
		shortcuts,
		type KeyHints,
		type Theme,
	} from '@svarness/presentation';
	import { onKeyPress } from 'opentui-svelte';
	import type {
		MouseEvent,
		ScrollBoxRenderable,
		TextRenderable,
	} from 'opentui-svelte/core';
	import { onMount, untrack, type Snippet } from 'svelte';
	import { cubicIn, cubicOut } from 'svelte/easing';
	import { Tween } from 'svelte/motion';
	import { side_panel_width, use_dimensions } from '../dimensions.ts';
	import { ui_preferences } from '../ui/context.ts';
	import Hints from '../ui/key-hints.svelte';
	import PickerFrame from '../ui/picker-frame.svelte';
	import Box from './box.svelte';
	import { text_width } from './index.ts';
	import { smooth_scroll, vertical_tick } from './smooth-scroll.ts';

	let {
		theme,
		onclose,
		title,
		footer,
		onmove,
		onback,
		ontab,
		pin,
		children,
	}: {
		theme: Theme;
		onclose: () => void;
		title: string;
		footer?: KeyHints | string;
		onmove?: (delta: number) => void;
		onback?: () => boolean;
		ontab?: (shift: boolean) => void;
		pin?: {
			width: number;
			active: boolean;
			activate?: () => void;
			top?: number;
			toggle: (top: number) => void;
		};
		children: Snippet<
			[number, (target: TextRenderable, line: number) => void]
		>;
	} = $props();

	const dimensions = use_dimensions();

	const width = $derived(
		pin?.width ?? side_panel_width(dimensions.width),
	);

	const docked = $derived(!!pin?.activate);
	const { reduced_motion } = ui_preferences();
	const inner = $derived(width - (pin ? 4 : 6));

	const pin_hint = $derived(
		shortcuts(['Ctrl+P', docked ? 'unpin' : 'pin']),
	);

	const other_hints = $derived(
		shortcuts(docked && ['Alt+S', 'chat'], ['Esc', 'close']),
	);

	const gap = 2;

	const available = $derived(
		inner -
			text_width(hint_text(pin_hint)) -
			text_width(hint_text(other_hints)) -
			2 * gap,
	);

	const offset = new Tween(reduced_motion() ? 0 : 1, {
		duration: 180,
		easing: cubicOut,
	});

	let closing = false;
	let scroll: ScrollBoxRenderable | undefined;
	let restore = untrack(() => pin?.top);
	let height = $state(0);

	const stacked = $derived(
		height >= 10 &&
			Array.isArray(footer) &&
			text_width(hint_text(footer)) > available,
	);

	onMount(() => {
		if (reduced_motion()) return;
		offset.target = 0;

		return () => void offset.set(0, { duration: 0 });
	});

	async function close() {
		if (closing) return;
		closing = true;

		if (!reduced_motion())
			await offset.set(1, {
				duration: 150 * (1 - offset.current),
				easing: cubicIn,
			});
		onclose();
	}

	function toggle() {
		if (closing || !pin) return;
		const change = pin.toggle;
		const top = scroll?.scrollTop ?? 0;
		onclose();
		change(top);
	}

	function center_line(target: TextRenderable, line: number) {
		const box = scroll;

		if (restore !== undefined) return;
		box?.afterLayout(() => {
			if (target.isDestroyed) return;
			const row = target.lineInfo.lineSources.indexOf(line - 1);

			if (row < 0) return;
			box.scrollBy(
				target.screenY -
					box.viewport.screenY +
					row -
					Math.floor(box.viewport.height / 2),
			);
		});
	}

	function move_selection(event: MouseEvent) {
		const delta = vertical_tick(event);

		if (!delta) return;
		event.stopPropagation();
		onmove?.(delta);
	}

	onKeyPress((key) => {
		if (key.defaultPrevented || (pin && !pin.active)) return;

		if (key.name === 'escape') {
			if (!onback?.()) void close();
		} else if (pin && key.ctrl && key.name === 'p') {
			key.preventDefault();
			toggle();

			return;
		} else if (key.name === 'tab' && ontab) {
			restore = undefined;
			scroll?.scrollTo(0);
			ontab(key.shift);
		} else if (onmove) return;
		else if (key.name === 'pageup') scroll?.scrollBy(-1, 'viewport');
		else if (key.name === 'pagedown') scroll?.scrollBy(1, 'viewport');
		else if (key.name === 'up') scroll?.scrollBy(-1);
		else if (key.name === 'down') scroll?.scrollBy(1);
		else if (key.name === 'home') scroll?.scrollTo(0);
		else if (key.name === 'end')
			scroll?.scrollTo(scroll.scrollHeight);
		else return;
		scroll?.scrollAcceleration.reset();
		key.preventDefault();
	});
</script>

<box
	position="absolute"
	onMouseDown={pin?.activate}
	onSizeChange={function () {
		height = this.height;
	}}
	right={-Math.round(width * offset.current)}
	top={0}
	{width}
	height="100%"
>
	<PickerFrame
		{title}
		{theme}
		{width}
		compact={!!pin}
		height="100%"
		footer={pin ? undefined : footer}
	>
		{#if onmove}
			<box flexGrow={1} minHeight={1} onMouseScroll={move_selection}>
				{@render children(Math.max(1, inner), center_line)}
			</box>
		{:else}
			<scrollbox
				flexGrow={1}
				minHeight={1}
				scrollX={false}
				scrollbarOptions={scroll_options(theme)}
				{@attach (el) => {
					const box = el.renderable;
					scroll = box;
					smooth_scroll(box, reduced_motion);
					if (restore !== undefined)
						box.afterLayout(() => box.scrollTo(restore ?? 0));
				}}
			>
				<box flexShrink={0}>
					{@render children(Math.max(1, inner - 1), center_line)}
				</box>
			</scrollbox>
		{/if}
		{#if pin}
			<Box
				flexShrink={0}
				flexDirection={stacked ? 'column' : 'row'}
				gap={stacked ? 0 : gap}
			>
				{#if pin.active}
					{#if footer && (stacked || available > 0)}
						<Hints
							{theme}
							hints={footer}
							width={stacked ? inner : available}
						/>
					{/if}
					<Box flexDirection="row" {gap}>
						<Hints {theme} hints={pin_hint} onclick={toggle} />
						<Hints {theme} hints={other_hints} />
					</Box>
				{:else}
					<Hints
						{theme}
						hints={shortcuts(['Alt+S', 'focus'])}
						onclick={pin.activate}
					/>
				{/if}
			</Box>
		{/if}
	</PickerFrame>
</box>
