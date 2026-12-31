<script lang="ts">
	import {
		chart_bars,
		split_list_row,
		validate,
	} from '@svarness/directives';
	import {
		notice_parts,
		plain_notice,
		themed_log,
		type CodeColors,
		type NoticeContent,
		type NoticeDirective,
	} from '@svarness/presentation';
	import {
		block_room,
		Box,
		Link,
		link_href,
		Span,
		Text,
		text_width,
	} from '../../primitives/index.ts';
	import ActivityRow from '../activity-row.svelte';
	import { notice_column, set_bar_column } from '../bar-labels.ts';
	import { Callout, Chart, Progress } from '../blocks.ts';
	import { set_block_theme } from '../context.ts';
	import Usage from '../directives/usage.svelte';
	import Report from '../report.svelte';
	import StyledText from '../styled-text.svelte';

	let {
		notice,
		theme,
		margin_top = 0,
	}: {
		notice: NoticeContent;
		theme: CodeColors;
		margin_top?: number;
	} = $props();

	const room = block_room();
	const lines = $derived(notice_parts(notice));

	const report = $derived(
		plain_notice(notice) || Array.isArray(notice)
			? undefined
			: notice,
	);

	const column = $derived(
		notice_column(lines, room() - 3, text_width),
	);

	set_block_theme(() => theme);
	set_bar_column(() => column);

	function notice_body(body: NoticeDirective['body']) {
		return Array.isArray(body) ? body.join('\n') : (body ?? '');
	}

	function notice_chart_rows(body: NoticeDirective['body']) {
		const items = Array.isArray(body)
			? body
			: body
				? body.split('\n')
				: [];

		return items.map((line) => split_list_row(line.trim()));
	}
</script>

{#snippet notice_directive(item: NoticeDirective)}
	{const checked = $derived(validate(item.directive, item.args))}
	{#if checked.ok}
		{const args = $derived(checked.args)}
		{#if item.directive === 'progress'}
			<Progress {...args} />
		{:else if item.directive === 'chart'}
			<Chart
				{...args}
				parsed={chart_bars(notice_chart_rows(item.body), false)}
			/>
		{:else if item.directive === 'details'}
			<ActivityRow
				item="details"
				summary={String(args.summary)}
				{theme}
			>
				<Text
					fg={theme.text}
					pre
					wrap
					content={notice_body(item.body)}
				/>
			</ActivityRow>
		{:else if item.directive === 'callout'}
			<Callout {...args} text={notice_body(item.body)} />
		{:else if item.directive === 'usage'}
			<Usage {args} {theme} />
		{/if}
	{/if}
{/snippet}

{#snippet body()}
	{#each lines as parts, l (l)}
		{#if
			Array.isArray(parts) &&
			parts.every((part) => part.role === 'failure')
		}
			<StyledText
				body={themed_log(parts, theme)}
				{theme}
				fg={theme.danger}
			/>
		{:else if Array.isArray(parts)}
			<Text fg={theme.text} pre>
				{#each parts as part, i (i)}
					{#if part.href}
						<Link href={link_href(part.href)} fg={theme.accent}>
							{part.text}
						</Link>
					{:else if part.role === 'heading'}
						<Span bold fg={theme.accent}>
							{part.text}
						</Span>
					{:else if part.role === 'failure'}
						<Span fg={theme.danger}>
							{part.text}
						</Span>
					{:else}
						{part.text}
					{/if}
				{/each}
			</Text>
		{:else}
			{@render notice_directive(parts)}
		{/if}
	{/each}
{/snippet}

{#if report || lines.length}
	<Box marginTop={margin_top} flexShrink={0}>
		{#if plain_notice(notice)}
			{@render body()}
		{:else}
			{#key notice}
				<Report {report} {theme}>
					{@render body()}
				</Report>
			{/key}
		{/if}
	</Box>
{/if}
