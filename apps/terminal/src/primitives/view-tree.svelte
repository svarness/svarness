<script lang="ts">
	import { scroll_options } from '@svarness/app/scroll-bar';
	import type { ViewAction } from '@svarness/domain/harness-api';
	import { MarkdownDocument } from '@svarness/markdown';
	import {
		disclosure_marker,
		type Theme,
	} from '@svarness/presentation';
	import { get_primitives } from '@svarness/ui';
	import ActivityRow from '@svarness/ui/activity-row.svelte';
	import Markdown from '@svarness/ui/markdown.svelte';
	import StyledText from '@svarness/ui/styled-text.svelte';
	import {
		MouseButton,
		ScrollBoxRenderable,
		type MouseEvent,
		type Renderable,
	} from 'opentui-svelte/core';
	import { flushSync } from 'svelte';
	import RenderedView from '../directives/view/host.svelte';
	import type { ViewItem } from '../extensions/view/frame.ts';
	import ComposerField from './composer-field.svelte';
	import ViewComposer from './view-composer.svelte';
	import ViewTree from './view-tree.svelte';

	let {
		item,
		theme,
		focused,
		focus,
		interact,
	}: {
		item: ViewItem;
		theme: Theme;
		focused?: string;
		focus: (id: string) => void;
		interact: (action: ViewAction) => Promise<void>;
	} = $props();

	const { Text, Box, Input, Image, block_room } = get_primitives();
	const room = block_room();
	const node = $derived(item.node);
	const active = $derived(item.id === focused);

	const layout = $derived({
		width: node.width,
		height: node.height,
		flexGrow: node.grow,
		flexShrink: node.grow || node.type === 'scroll' ? 1 : 0,
	});

	let draft = $state<string>();

	function select(event: MouseEvent) {
		if (event.button !== MouseButton.LEFT) return;
		event.stopPropagation();

		if (item.hidden_by !== undefined) return event.preventDefault();
		focus(item.id);

		if (item.press) {
			event.preventDefault();
			void interact(item.press);
		}
	}

	function reveal({ renderable }: { renderable: Renderable }) {
		if (!active) return;

		for (
			let parent = renderable.parent;
			parent;
			parent = parent.parent
		)
			if (parent instanceof ScrollBoxRenderable)
				parent.scrollChildIntoView(renderable);
	}
</script>

{#snippet children()}
	{#each item.children as child (child.id)}
		<ViewTree item={child} {theme} {focused} {focus} {interact} />
	{/each}
{/snippet}

{#if node.type === 'scroll'}
	<scrollbox
		{...layout}
		scrollX={false}
		stickyScroll={node.follow ?? false}
		stickyStart={node.follow ? 'bottom' : undefined}
		focused={active}
		onMouseDown={select}
		scrollbarOptions={scroll_options(theme)}
	>
		{@render children()}
	</scrollbox>
{:else if
	node.type === 'row' || node.type === 'column' || node.type === 'box'
}
	<Box
		{...layout}
		flexDirection={node.type === 'row' ? 'row' : 'column'}
		gap={node.gap}
		padding={node.padding}
		{...
			node.border
				? { border: node.border, borderColor: theme.border }
				: {}
		}
		overflow="hidden"
	>
		{@render children()}
	</Box>
{:else if node.type === 'section'}
	{const section = $derived(node)}
	<Box {...layout} overflow="hidden">
		<ActivityRow item="view_section" {theme} open={section.open}>
			{#snippet header(shown)}
				<box
					backgroundColor={active ? theme.background : undefined}
					onMouseDown={select}
					{@attach reveal}
				>
					<Text
						pre
						selectable={false}
						fg={active ? theme.accent : theme.text}
						bold={active}
						content={`  ${disclosure_marker(shown)}${section.label}`}
					/>
				</box>
			{/snippet}
			{@render children()}
		</ActivityRow>
	</Box>
{:else if node.type === 'divider'}
	<Box {...layout} border={['top']} borderColor={theme.border} />
{:else if
	node.type === 'button' ||
	node.type === 'input' ||
	node.type === 'composer'
}
	<box
		{...layout}
		backgroundColor={
			node.type === 'button' && (active || node.selected)
				? theme.background
				: undefined
		}
		onMouseDown={select}
		{@attach reveal}
	>
		{#if node.type === 'button'}
			<Text
				pre
				fg={active ? theme.accent : theme.text}
				bold={active || node.selected}
				content={'  ' + node.label}
			/>
		{:else if node.type === 'composer'}
			<ViewComposer
				id={item.id}
				field={node}
				{theme}
				{active}
				{interact}
			/>
		{:else}
			{const field = $derived(node)}
			{const value = $derived(field.value ?? draft ?? '')}
			{const change = (next: string) => {
				// OpenTUI also emits input when applying a rendered value.
				if (next === draft) return;
				draft = next;
				if (field.on_input && next !== field.value)
					void interact(() => field.on_input?.(next));
			}}
			{const submit = () =>
				void interact(() =>
					field.on_submit?.(field.value ?? draft ?? ''),
				)}
			{#if field.multiline}
				<ComposerField
					{theme}
					{value}
					focused={active}
					label={() => field.title ?? ''}
					tint={field.tone && theme[field.tone]}
					placeholder={field.placeholder ?? ''}
					onchange={(input) => change(input.plainText)}
					onsubmit={() => {
						// Apply a cleared draft before the next key reaches the editor.
						flushSync(submit);
					}}
				/>
			{:else}
				<Input
					focused={active}
					{value}
					placeholder={field.placeholder}
					fg={theme.text}
					bg={theme.background}
					placeholder_color={theme.muted}
					cursor_color={theme.accent}
					oninput={change}
					onsubmit={submit}
				/>
			{/if}
		{/if}
	</box>
{:else}
	<Box {...layout}>
		{#if node.type === 'text'}
			<Text
				fg={theme[node.tone ?? 'text']}
				pre
				wrap
				bold={node.bold}
				content={node.content}
			/>
		{:else if node.type === 'code'}
			<StyledText code={node.content} info={node.language} {theme} />
		{:else if node.type === 'view'}
			<RenderedView record={node} {theme} />
		{:else if node.type === 'image'}
			<Image
				source={node.source}
				alt={node.alt}
				area="extensions"
				width={typeof node.width === 'number' ? node.width : room()}
				maxHeight={
					typeof node.height === 'number' ? node.height : undefined
				}
			/>
		{:else if node.type === 'markdown'}
			{const doc = $derived(MarkdownDocument.parse(node.content))}
			<Markdown node={doc.root} {theme} area="extensions" />
		{/if}
	</Box>
{/if}
