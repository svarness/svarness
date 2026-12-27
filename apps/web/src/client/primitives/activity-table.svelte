<script lang="ts" module>
	export type ActivityCell = {
		value: string | number;
		text?: string;
		title?: string;
		href?: string;
		inspect?: () => void;
		danger?: boolean;
	};

	export type ActivityRow = {
		id: string | number;
		cells: ActivityCell[];
		failed?: boolean;
		category?: string;
	};
</script>

<script lang="ts">
	import Button from '#lib/components/ui/button/button.svelte';
	import Checkbox from '#lib/components/ui/checkbox/checkbox.svelte';
	import Input from '#lib/components/ui/input/input.svelte';
	import Label from '#lib/components/ui/label/label.svelte';
	import * as NativeSelect from '#lib/components/ui/native-select/index.ts';
	import * as Table from '#lib/components/ui/table/index.ts';
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import { getAbortSignal } from 'svelte';
	import Tooltips from './tooltips.svelte';

	let {
		search,
		label,
		headings,
		rows,
		category,
		initial = 0,
	}: {
		label: string;
		search?: (
			query: string,
			signal: AbortSignal,
		) => Promise<ReadonlySet<number>>;
		headings: string[];
		rows: ActivityRow[];
		category?: string;
		initial?: number;
	} = $props();

	let query = $state('');
	let selected = $state('');
	let failures = $state(false);
	let sort = $derived(initial);
	let descending = $state(true);
	const SortIcon = $derived(descending ? ArrowDown : ArrowUp);

	const categories = $derived(
		[
			...new Set(rows.map((row) => row.category).filter(Boolean)),
		].sort(),
	);

	const collator = new Intl.Collator(undefined, { numeric: true });

	const needle = $derived(query.trim());

	const matching = $derived(
		search && needle ? search(needle, getAbortSignal()) : undefined,
	);

	function filter(ids?: ReadonlySet<number>) {
		const local = needle.toLowerCase();

		return rows
			.filter((row) => {
				if (failures && !row.failed) return false;

				if (selected && row.category !== selected) return false;

				if (ids) return ids.has(Number(row.id));

				return (
					!local ||
					row.cells.some(
						(cell) =>
							cell.title?.toLowerCase().includes(local) ||
							(cell.text ?? String(cell.value))
								.toLowerCase()
								.includes(local),
					)
				);
			})
			.sort((a, b) => {
				const x = a.cells[sort].value;
				const y = b.cells[sort].value;

				const diff =
					Number.isFinite(x) && Number.isFinite(y)
						? Number(x) - Number(y)
						: collator.compare(String(x), String(y));

				return descending ? -diff : diff;
			});
	}

	const batch = 100;
	let limit = $state(batch);
</script>

<div class="trace-controls">
	<Input
		type="search"
		placeholder="Search {label}"
		aria-label="Search {label}"
		bind:value={query}
	/>
	{#if category}
		<NativeSelect.Root aria-label={category} bind:value={selected}>
			<NativeSelect.Option value="">
				All {category}
			</NativeSelect.Option>
			{#each categories as name (name)}
				<NativeSelect.Option value={name}>
					{name}
				</NativeSelect.Option>
			{/each}
		</NativeSelect.Root>
	{/if}
	<Label>
		Sort
		<NativeSelect.Root bind:value={sort}>
			{#each headings as heading, i (heading)}
				<NativeSelect.Option value={i}>
					{heading}
				</NativeSelect.Option>
			{/each}
		</NativeSelect.Root>
	</Label>
	<NativeSelect.Root aria-label="Order" bind:value={descending}>
		<NativeSelect.Option value={true}>
			Descending
		</NativeSelect.Option><NativeSelect.Option value={false}>
			Ascending
		</NativeSelect.Option>
	</NativeSelect.Root>
	<Label><Checkbox bind:checked={failures} /> Failures only</Label>
	{#if search}
		<span class="muted">
			Search JSON, e.g.
			<code>tool:read type:tool_end json:arguments.path=src</code>
		</span>
	{/if}
</div>
{#await matching}
	<p class="muted">Searching…</p>
{:then ids}
	{@render results(filter(ids))}
{:catch}
	<p class="muted">
		JSON search unavailable. Showing matching table cells.
	</p>
	{@render results(filter())}
{/await}

{#snippet results(filtered: ActivityRow[])}
	<span class="muted">{filtered.length} / {rows.length}</span>
	<Tooltips>
		{#snippet children(Trigger)}
			<Table.Root aria-label={label}>
				<Table.Header>
					<Table.Row>
						{#each headings as heading, i (heading)}
							{const direction = $derived(
								descending ? 'descending' : 'ascending',
							)}
							<Table.Head
								aria-sort={sort === i ? direction : undefined}
							>
								{heading}
								{#if sort === i}<SortIcon />{/if}
							</Table.Head>
						{/each}
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each filtered.slice(0, limit) as row (row.id)}
						<Table.Row>
							{#each row.cells as cell, i (headings[i])}
								<Table.Cell
									title={cell.title}
									class={{ danger: cell.danger }}
								>
									{#if cell.href}
										<a href={cell.href}>
											{cell.text ?? cell.value}
										</a>
									{:else if cell.inspect}
										<Trigger
											payload="Open JSON (Enter)"
											aria-keyshortcuts="Enter Space"
											onclick={cell.inspect}
										>
											{#snippet child({ props })}
												<Button {...props}>
													{cell.text ?? cell.value}
												</Button>
											{/snippet}
										</Trigger>
									{:else}
										{cell.text ?? cell.value}
									{/if}
								</Table.Cell>
							{/each}
						</Table.Row>
					{:else}
						<Table.Row>
							<Table.Cell colspan={headings.length} class="muted">
								No matching {label}.
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/snippet}
	</Tooltips>
	{#if filtered.length > batch}
		<Label>
			Rows
			<NativeSelect.Root bind:value={limit}>
				{#each [batch, 500, 1000] as size (size)}
					<NativeSelect.Option value={size}>
						{size}
					</NativeSelect.Option>
				{/each}
				<NativeSelect.Option value={Infinity}>
					All
				</NativeSelect.Option>
			</NativeSelect.Root>
		</Label>
	{/if}
{/snippet}
