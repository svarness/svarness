<script lang="ts">
	import type { ViewBlock, ViewInline } from '@svarness/domain';
	import {
		Callout,
		Chart,
		Cut,
		Link,
		Progress,
		Tree,
	} from '../blocks.ts';
	import { get_primitives } from '../primitives.ts';

	let { node, cut = false }: { node: ViewBlock; cut?: boolean } =
		$props();

	const { Box, Text, Span } = get_primitives();
</script>

{#snippet inline(item: ViewInline)}
	{#if typeof item === 'string'}
		{item}
	{:else if item.type === 'span'}
		<Span
			fg={item.fg}
			bg={item.bg}
			bold={item.bold}
			italic={item.italic}
		>
			{item.text ?? item.content ?? ''}
		</Span>
	{:else if item.type === 'link'}
		<Link href={item.href} fg={item.fg}>
			{item.text ?? item.content ?? item.href ?? ''}
		</Link>
	{/if}
{/snippet}

{#snippet block(item: ViewBlock)}
	{#if item.type === 'box'}
		<Box
			flexDirection={item.flexDirection}
			gap={item.gap}
			padding={item.padding}
			paddingX={item.paddingX}
			paddingY={item.paddingY}
			paddingLeft={item.paddingLeft}
			margin={item.margin}
			marginTop={item.marginTop}
			border={item.border}
			borderColor={item.borderColor}
			backgroundColor={item.backgroundColor}
			width={item.width}
			height={item.height}
			flexGrow={item.flexGrow}
			flexShrink={item.flexShrink}
		>
			{#each item.children ?? [] as child, i (i)}
				{@render block(child)}
			{/each}
		</Box>
	{:else if item.type === 'text'}
		{#if item.children?.length}
			<Text
				fg={item.fg}
				bg={item.bg}
				bold={item.bold}
				italic={item.italic}
				pre={item.pre}
			>
				{#each item.children as child, i (i)}
					{@render inline(child)}
				{/each}
			</Text>
		{:else}
			<Text
				fg={item.fg}
				bg={item.bg}
				bold={item.bold}
				italic={item.italic}
				pre={item.pre}
				content={item.text ?? item.content ?? ''}
			/>
		{/if}
	{:else if item.type === 'callout'}
		<Callout kind={item.kind} title={item.title} text={item.text} />
	{:else if item.type === 'chart'}
		<Chart
			title={item.title}
			type={item.chart_type}
			rows={item.rows as never}
		/>
	{:else if item.type === 'tree'}
		<Tree title={item.title} paths={item.paths as never} />
	{:else if item.type === 'progress'}
		<Progress
			value={item.value as never}
			max={item.max as never}
			label={item.label}
		/>
	{/if}
{/snippet}

{@render block(node)}
<Cut {cut} />
