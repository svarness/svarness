<script module lang="ts">
	import {
		chart_bars,
		type DirectiveArgs,
	} from '@svarness/directives';
	import {
		chart_rows,
		nodes_of,
		read_directive,
		read_label,
		tree_entries,
	} from '@svarness/presentation';
	import type { Component } from 'svelte';
	import View from '../../directives/view/host.svelte';
	import {
		Image,
		Link,
		link_href,
		Text,
		text_room,
		text_width,
	} from '../../primitives/index.ts';
	import ActivityRow from '../activity-row.svelte';
	import { Callout, Chart, Progress, Tree } from '../blocks.ts';
	import CheckView from '../check/view.svelte';
	import {
		set_block_theme,
		type DirectiveProps,
	} from '../context.ts';
	import Markdown from '../markdown.svelte';
	import { activity_row, reply_parts } from '../reply/parts.ts';
	import SkillView from '../skill-view.svelte';
	import Thinking from '../thinking.svelte';
	import WidgetView from '../widgets/view.svelte';
	import Usage from './usage.svelte';

	const directive_renderers = new Map<
		string,
		Component<DirectiveProps & { args: DirectiveArgs }>
	>([
		['usage', Usage],
		['check', CheckView],
		['widget', WidgetView],
		['skill', SkillView],
	]);
</script>

<script lang="ts">
	let {
		node,
		theme,
		streaming = false,
		area,
		directory,
	}: DirectiveProps = $props();

	const room = text_room();
	const parts = reply_parts();

	set_block_theme(() => theme);

	const { name, spec, container, checked, record } = $derived(
		read_directive(node),
	);

	const Draw = $derived(directive_renderers.get(name));
	const visible = $derived(!record || parts?.owns(node.id));
</script>

{#if checked.ok && visible}
	{const args = $derived(checked.args)}
	{const activity = $derived(
		activity_row(
			parts,
			name,
			Number(args.index),
			theme,
			room,
			text_width,
		),
	)}
	{#if activity}
		<ActivityRow item={activity.item} {theme} {...activity.row} />
	{:else if Draw}
		<Draw {node} {args} {theme} {streaming} />
	{:else if name === 'callout'}
		<Callout {...args}>
			<Markdown {node} {theme} {streaming} {area} {directory} />
		</Callout>
	{:else if name === 'details'}
		<ActivityRow
			item="details"
			summary={String(args.summary)}
			{theme}
		>
			<Markdown {node} {theme} {streaming} {area} {directory} />
		</ActivityRow>
	{:else if name === 'progress'}
		<Progress {...args} />
	{:else if name === 'chart'}
		<Chart
			{...args}
			parsed={chart_bars(chart_rows(node), streaming && !node.closed)}
		/>
	{:else if name === 'tree'}
		<Tree
			{...args}
			entries={nodes_of(node, 'list').flatMap(tree_entries)}
		/>
	{:else if name === 'view'}
		<View index={Number(args.index)} {theme} />
	{:else if name === 'thinking'}
		{const thinking = $derived(parts?.thinking?.(Number(args.index)))}
		{#if thinking}
			<Thinking {thinking} {theme} {streaming} width={room()} />
		{/if}
	{:else if name === 'read'}
		{const read = $derived(parts?.read?.(Number(args.index)))}
		{#if read && 'images' in read}
			{#each read.images as data, i (i)}
				<Image
					source={{ data }}
					alt={`${read.tool} image ${i + 1}`}
					area="transcript"
					width={room()}
				/>
			{/each}
		{:else if read}
			{const href = $derived(
				read.failed ? '' : link_href(read.path, 'path'),
			)}
			{const text = $derived(read_label(read.path, read.failed))}
			<ActivityRow
				item="read"
				{theme}
				tone={read.failed ? 'danger' : 'muted'}
			>
				{#snippet label()}
					{#if href}<Link {href}>{text}</Link>{:else}{text}{/if}
				{/snippet}
			</ActivityRow>
		{/if}
	{/if}
{:else if !spec?.internal}
	<Text
		fg={theme.muted}
		wrap
		content={`⚠ ::${name}: ${checked.ok ? 'no component' : checked.error}`}
	/>
	{#if container}
		<Markdown {node} {theme} {streaming} {area} {directory} />
	{/if}
{/if}
