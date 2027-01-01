<script lang="ts">
	import { row_hint } from '@svarness/app/settings/fields';
	import {
		initial_section,
		settings_actions,
		settings_help,
		settings_key_hint,
		settings_layout,
		settings_page,
		settings_rows,
		turn_section,
		type SectionRow,
		type SettingsRow,
		type SettingsSection,
		type TextRow,
	} from '@svarness/app/settings/rows';
	import type {
		Field,
		PickKey,
		Settings,
	} from '@svarness/app/settings/settings.svelte';
	import { error_text } from '@svarness/core';
	import { read_role, role_path } from '@svarness/model';
	import {
		hint_text,
		token_style,
		wrap_pieces,
		type Theme,
	} from '@svarness/presentation';
	import { onKeyPress } from 'opentui-svelte';
	import { onDestroy, untrack } from 'svelte';
	import { use_dimensions } from '../dimensions.ts';
	import {
		Box,
		Input,
		Span,
		Text,
		text_width,
	} from '../primitives/index.ts';
	import RoleEditor from '../role-editor.svelte';
	import {
		set_ui_preferences,
		ui_preferences,
	} from '../ui/context.ts';
	import PickerFrame from '../ui/picker-frame.svelte';
	import { reveal_selection } from '../ui/reveal-rows.svelte.ts';
	import Row from './row.svelte';

	let {
		settings,
		theme,
		onpick,
		onclose,
		initial,
	}: {
		settings: Settings;
		theme: Theme;
		onpick?: (key: PickKey) => void;
		onclose: () => void;
		initial?: Field['key'];
	} = $props();

	const focus = untrack(() => initial_section(settings, initial));

	let stack = $state.raw<
		readonly {
			section: NonNullable<SettingsSection>;
			outer: number;
		}[]
	>([]);

	const section: SettingsSection = $derived(stack.at(-1)?.section);
	const page = $derived(settings_page(settings, section));

	let filter = $state('');
	let search = $derived(filter.trim().toLowerCase());

	let shown: readonly SettingsRow[] = $derived(
		settings_rows(settings, section, search),
	);

	const start = () =>
		Math.max(
			0,
			shown.findIndex((f) => f.key === focus),
		);

	const parent_prefs = ui_preferences();

	set_ui_preferences({
		...parent_prefs,
		reduced_motion: () => settings.reduce_motion === 'on',
	});

	const dimensions = use_dimensions();
	let selected = $state(start());

	let mode = $state.raw<
		| { name: 'browse' | 'edit' }
		| { name: 'role'; path: string; contents?: string }
	>({ name: 'browse' });

	const editing = $derived(mode.name === 'edit');
	let error = $state('');
	let pending_toggle: symbol | undefined;
	let notice = $state('');

	const at = $derived(
		Math.min(selected, Math.max(0, shown.length - 1)),
	);

	const field: SettingsRow | undefined = $derived(shown[at]);

	const report = $derived.by(() => {
		if (field && 'group' in field && field.group)
			return (
				settings.extensions.groups.get(field.group)?.report ?? []
			);

		return page?.report ?? [];
	});

	const width = $derived(Math.min(64, dimensions.width));
	const room = $derived(Math.max(1, width - 6));

	const layout = $derived(settings_layout(room));

	const actions = $derived(settings_actions(field, filter));

	const footer = $derived(
		settings_key_hint(field, { editing, section, ...actions }),
	);

	const nested = $derived(!search && !section);

	function indent(row: SettingsRow) {
		if (row.kind === 'heading') return 0;

		return nested ? layout.indent : 2;
	}

	function hint(row: SettingsRow) {
		if (row.kind === 'heading' && layout.summaries) return '';

		if (row.kind === 'action' && notice) return notice;

		return row_hint(row, settings.database);
	}

	function lines(text: string, width = room) {
		return text
			? wrap_pieces(
					[{ text, style: {} }],
					Math.max(1, width),
					text_width,
				).length
			: 0;
	}

	const hint_height = reveal_selection(
		() => field?.key,
		() => (field ? lines(hint(field), room - indent(field) - 2) : 0),
	);

	const empty_note = $derived(
		!search && field ? (page?.empty ?? '') : '',
	);

	const count = $derived.by(() => {
		const details =
			shown.reduce((sum, row) => sum + hint_height(row.key), 0) +
			lines(error) +
			lines(empty_note) +
			report.reduce((sum, line) => sum + lines(line), 0);

		// Frame, filter and the gap before the footer.
		return Math.max(
			1,
			dimensions.height - 6 - lines(hint_text(footer)) - details,
		);
	});

	let first = $derived.by(() => {
		const rows =
			field?.kind === 'heading' && !settings.folds.has(field.id)
				? Math.min(field.count, count - 1)
				: 0;

		return Math.max(
			0,
			Math.min(at + rows - count + 1, shown.length - count),
		);
	});

	let visible = $derived(shown.slice(first, first + count));

	const title = $derived(
		stack.length
			? [
					'Settings',
					...stack
						.map(
							(item) => settings_page(settings, item.section)?.title,
						)
						.filter(Boolean),
				].join(' › ')
			: 'Settings',
	);

	function enter(target: NonNullable<SettingsSection>) {
		stack = [
			...stack,
			{ section: target, outer: filter ? 0 : selected },
		];
		filter = '';
		selected = 0;
	}

	function leave() {
		pending_toggle = undefined;
		selected = stack.at(-1)?.outer ?? 0;
		stack = stack.slice(0, -1);
		error = '';
	}

	function move(step: number) {
		if (shown.length)
			selected = (at + step + shown.length) % shown.length;
	}

	function apply(change: () => void) {
		try {
			change();
			error = '';

			return true;
		} catch (e) {
			error = error_text(e);

			return false;
		}
	}

	function save(key: Field['key'], value: string) {
		return apply(() => settings.set(key, value));
	}

	function submit(row: TextRow, value: string) {
		const saved =
			'save' in row
				? apply(() => row.save(value))
				: save(row.key, value);

		if (saved) mode = { name: 'browse' };
	}

	function stay(key: string) {
		const at = shown.findIndex((r) => r.key === key);

		if (at >= 0) selected = at;
	}

	let unfolding: ReturnType<typeof setInterval> | undefined;

	function turn(head: SectionRow, folded: boolean) {
		clearInterval(unfolding);
		const animate = turn_section(settings, shown, head.id, folded);
		stay(head.key);

		if (!animate) return;

		unfolding = setInterval(() => {
			const key = field?.key;

			if (!settings.folds.step()) clearInterval(unfolding);

			if (key) stay(key);
		}, 20);
	}

	onDestroy(() => {
		pending_toggle = undefined;
		clearInterval(unfolding);
		settings.folds.settle();
	});

	function jump(step: 1 | -1) {
		if (section || search) return;

		const heads = shown.flatMap((r, i) =>
			r.kind === 'heading' ? [i] : [],
		);

		const to =
			step > 0
				? (heads.find((i) => i > selected) ?? heads[0])
				: (heads.findLast((i) => i < selected) ?? heads.at(-1));

		if (to !== undefined) selected = to;
	}

	async function toggle(
		row: Extract<SettingsRow, { kind: 'toggle' }>,
	) {
		const request = Symbol();
		pending_toggle = request;
		error = '';

		try {
			await row.toggle();
		} catch (e) {
			if (pending_toggle === request) error = error_text(e);
		}
	}

	function cycle(step: number) {
		if (!actions.arrows) return;

		if (field?.kind === 'heading') return turn(field, step < 0);

		if (field?.kind === 'extension') {
			const row = field;

			return apply(() => row.cycle(step));
		}

		if (field?.kind === 'toggle') return void toggle(field);

		if (field?.kind !== 'choice') return;
		const options = settings.choices(field);

		if (!options.length) return;

		const at = options.findIndex(
			(o) => o.value === settings.get(field.key),
		);

		const next =
			options[(at + step + options.length) % options.length];

		save(field.key, next.value);
	}

	function cancel_edit() {
		mode = { name: 'browse' };
		error = '';
	}

	function activate(index: number) {
		if (editing) cancel_edit();
		selected = index;

		if (!field) return;

		if (field.kind === 'heading')
			turn(field, !settings.folds.has(field.id));
		else if (field.kind === 'file' || field.kind === 'action') {
			try {
				error = '';
				notice = '';

				if (field.kind === 'action')
					notice = settings.session_model.save_default();
				else {
					const path = role_path();
					mode = { name: 'role', path, contents: read_role(path) };
				}
			} catch (e) {
				error = error_text(e);
			}
		} else if (field.kind === 'group') enter(field.key);
		else if (field.kind === 'text') mode = { name: 'edit' };
		else if (field.kind === 'pick') onpick?.(field.key);
		else cycle(1);
	}

	onKeyPress((key) => {
		if (mode.name === 'role') return;

		if (editing) {
			if (key.name !== 'escape') return;
			cancel_edit();
		} else if (key.name === 'escape') {
			if (filter) filter = '';
			else if (section) leave();
			else onclose();
		} else if (key.name === 'up' || (key.name === 'tab' && key.shift))
			move(-1);
		else if (key.name === 'down' || key.name === 'tab') move(1);
		else if (key.name === 'pageup') jump(-1);
		else if (key.name === 'pagedown') jump(1);
		else if (key.name === 'left') cycle(-1);
		else if (key.name === 'right') cycle(1);
		else if (
			key.name === 'return' ||
			(key.name === 'space' && actions.space)
		)
			activate(at);
		else return;
		key.preventDefault();
	});
</script>

{#if mode.name === 'role'}
	<RoleEditor
		path={mode.path}
		contents={mode.contents}
		{theme}
		onclose={() => (mode = { name: 'browse' })}
	/>
{:else}
	<PickerFrame {title} {theme} {width} {footer}>
		<Input
			focused={!editing}
			value={filter}
			placeholder="Type to filter…"
			oninput={(value) => {
				filter = value;
				selected = 0;
			}}
			fg={theme.text}
			bg={theme.surface}
			placeholder_color={theme.muted}
			cursor_color={theme.accent}
		/>
		{#each visible as f, n (f.key)}
			{const i = $derived(first + n)}
			{const active = $derived(i === at)}
			{const height = $derived(hint_height(f.key))}
			{const offset = $derived(indent(f))}
			<Box
				paddingLeft={offset}
				backgroundColor={active ? theme.background : theme.surface}
				flexShrink={0}
			>
				<Box
					flexDirection="row"
					height={1}
					onclick={() => activate(i)}
				>
					<Row
						{f}
						{active}
						arrows={active && actions.arrows && f.kind !== 'heading'}
						{editing}
						{settings}
						{theme}
						{layout}
						indent={offset}
						onsave={submit}
					/>
				</Box>
				{#if height}
					{const parts = $derived(
						settings_help(hint(f), settings.database?.location.path),
					)}
					<Box
						paddingLeft={2}
						{height}
						overflow="hidden"
						flexShrink={0}
					>
						<Text fg={theme.muted} wrap>
							{#each parts as part, index (index)}
								<Span
									italic={!part.token}
									{...token_style(part.token, theme)}
								>
									{part.text}
								</Span>
							{/each}
						</Text>
					</Box>
				{/if}
			</Box>
		{/each}
		{#if !field}
			<Text
				fg={theme.muted}
				content={search ? 'No matches' : (page?.empty ?? '')}
			/>
		{:else if empty_note}
			<Text fg={theme.muted} content={empty_note} />
		{/if}
		{#each report as line, i (i)}
			<Text fg={theme.muted} content={line} />
		{/each}
		{#if error}<Text fg={theme.danger} content={error} />{/if}
	</PickerFrame>
{/if}
