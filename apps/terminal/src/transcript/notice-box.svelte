<script lang="ts">
	import type { ExtensionNotice } from '@svarness/app/services';
	import { clip_label } from '@svarness/app/status';
	import {
		chart_bars,
		split_list_row,
		validate,
	} from '@svarness/directives';
	import type { ShellTask } from '@svarness/domain';
	import {
		command_one_line,
		command_tone,
		notice_box_id,
		notice_parts,
		plain_notice,
		task_heading,
		themed_log,
		type NoticeContent,
		type NoticeDirective,
		type StartupNotice,
		type Theme,
	} from '@svarness/presentation';
	import {
		block_room,
		Box,
		Link,
		link_href,
		Span,
		Text,
		text_room,
		text_width,
	} from '../primitives/index.ts';
	import ActivityRow from '../ui/activity-row.svelte';
	import { notice_column, set_bar_column } from '../ui/bar-labels.ts';
	import { Callout, Chart, Progress } from '../ui/blocks.ts';
	import { set_block_theme } from '../ui/context.ts';
	import Usage from '../ui/directives/usage.svelte';
	import Report from '../ui/report.svelte';
	import StyledText from '../ui/styled-text.svelte';

	let {
		notice,
		startup_notice,
		notices,
		completed,
		error,
		theme,
	}: {
		notices?: readonly ExtensionNotice[];
		completed?: readonly ShellTask[];
		error?: string;
		notice?: NoticeContent;
		startup_notice?: StartupNotice;
		theme: Theme;
	} = $props();

	const room = text_room();
	const bar_room = block_room();

	const restored = $derived(
		notice === undefined ? startup_notice?.restored : undefined,
	);

	const text = $derived(notice ?? startup_notice?.text ?? '');
	const lines = $derived(text ? notice_parts(text) : []);

	const report = $derived(
		!text || plain_notice(text) || Array.isArray(text)
			? undefined
			: text,
	);

	const column = $derived(
		notice_column(lines, bar_room() - 3, text_width),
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

{#if text || restored !== undefined}
	<Box id={notice_box_id} marginTop={1} flexShrink={0}>
		{#if restored !== undefined}
			<Callout
				kind={restored ? 'info' : 'warning'}
				title={
					restored
						? 'Conversation restored.'
						: 'New conversation started. No saved conversation was found.'
				}
				text="Reload rereads settings and extensions."
			/>
		{/if}
		{#if report || lines.length}
			<Box flexShrink={0}>
				{#if plain_notice(text)}
					{@render body()}
				{:else}
					{#key text}
						<Report {report} {theme}>
							{@render body()}
						</Report>
					{/key}
				{/if}
			</Box>
		{/if}
	</Box>
{/if}
{#each notices ?? [] as item (item.id)}
	{const split = $derived(item.text.indexOf('\n'))}
	<Box marginTop={1} flexShrink={0}>
		{#if split > 0 && split < item.text.length - 1}
			<ActivityRow
				item="notice"
				summary={item.text.slice(0, split)}
				{theme}
			>
				<Text
					fg={theme.text}
					content={item.text.slice(split + 1)}
					pre
					wrap
				/>
			</ActivityRow>
		{:else}
			<Text fg={theme.text} content={item.text} pre wrap />
		{/if}
	</Box>
{/each}
{#each completed ?? [] as task (task.id)}
	<Text
		fg={theme[command_tone(task)]}
		content={clip_label(
			`/tasks  ${task_heading(task)}  ${command_one_line(task.command)}`,
			room(),
		)}
	/>
{/each}
{#if error}
	<Box marginTop={1} flexShrink={0}>
		<Text fg={theme.danger} content={'Request failed: ' + error} />
	</Box>
{/if}
