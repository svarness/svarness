<script lang="ts">
	import { error_text, view_data } from '@svarness/core';
	import {
		prepare_view,
		view_name_problem,
		type ViewRecord,
	} from '@svarness/domain';
	import {
		view_not_available_text,
		type CodeColors,
	} from '@svarness/presentation';
	import {
		get_primitives,
		reply_parts,
		set_block_theme,
	} from '@svarness/ui';
	import ViewRender from '@svarness/ui/view-render.svelte';

	let props: { theme: CodeColors } & (
		| { index: number }
		| { record: ViewRecord }
	) = $props();

	const { Box, Text } = get_primitives();
	const parts = reply_parts();
	const theme = $derived(props.theme);

	set_block_theme(() => theme);

	function extension_record(record: ViewRecord): ViewRecord {
		const problem = record.error ?? view_name_problem(record.name);

		if (problem) return { ...record, error: problem };

		try {
			const snapshot = view_data(JSON.stringify(record.data));

			return 'error' in snapshot
				? { ...record, error: snapshot.error }
				: { ...record, data: snapshot.kept };
		} catch {
			return { ...record, error: 'View data must be JSON.' };
		}
	}

	const view = $derived(
		'record' in props
			? extension_record(props.record)
			: parts?.view(props.index),
	);

	const prepared = $derived.by(() => {
		if (!view || view.error) return undefined;

		const raw =
			'record' in props ? view.data : $state.snapshot(view.data);

		return prepare_view(raw);
	});

	const one_line = (error: unknown) =>
		error_text(error).split('\n')[0].slice(0, 200);
</script>

{#snippet warning(message: string)}
	<Text
		wrap
		fg={theme.warning}
		content={`⚠ view "${view?.name ?? ''}": ${message}`}
	/>
{/snippet}

{#if view}
	{#if view.error || !prepared}
		{@render warning(view.error ?? view_not_available_text)}
	{:else if !prepared.ok}
		{@render warning(prepared.errors[0] ?? view_not_available_text)}
	{:else}
		<svelte:boundary>
			<Box
				flexShrink={0}
				border={['left']}
				borderColor={theme.border}
				paddingX={1}
			>
				<Text fg={theme.muted} content={view.name} />
				<ViewRender node={prepared.node} cut={prepared.cut} />
			</Box>
			{#snippet failed(error)}
				{@render warning(one_line(error))}
			{/snippet}
		</svelte:boundary>
	{/if}
{/if}
