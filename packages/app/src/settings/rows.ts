import type { ExtensionToggle } from '@svarness/domain/harness-api';
import {
	disclosure_marker,
	path_language,
	shortcuts,
	type Segment,
} from '@svarness/presentation';
import type { ExtensionRow } from './extension/choices.svelte.ts';
import {
	switch_key,
	type SettingsGroup,
} from './extension/settings.svelte.ts';
import {
	extensions_section,
	section_of,
	settings_sections,
} from './sections.ts';
import {
	fields,
	type Field,
	type Settings,
} from './settings.svelte.ts';

const default_row = {
	kind: 'action',
	key: 'model_default',
	label: 'Save as default',
	hint: 'Save this session’s provider, model and thinking level for new sessions.',
} as const;

const role_row = {
	kind: 'file',
	key: 'role',
	label: 'Personal role',
	hint: 'Open your role.md. You can also ask the agent to change your role.',
} as const;

export type SectionRow = {
	kind: 'heading';
	key: string;
	label: string;
	hint: string;
	id: string;
	count: number;
};

export type GroupRow = {
	kind: 'group';
	id: string;
	key: string;
	label: string;
	hint: string;
	value?: string;
	tone?: 'muted';
	terms?: readonly string[];
};

export type SettingsPage = {
	title: string;
	rows: readonly SettingsRow[];
	empty: string;
	report: readonly string[];
};

export type SettingsRow =
	| SectionRow
	| ExtensionRow
	| typeof role_row
	| typeof default_row
	| Field
	| GroupRow
	| (ExtensionToggle & { kind: 'toggle' });

export type TextRow = Extract<SettingsRow, { kind: 'text' }>;

function is_extension(row: SettingsRow) {
	return (
		row.kind === 'extension' || row.kind === 'group' || 'save' in row
	);
}

export type SettingsSection = string | undefined;

const sections = [...settings_sections, extensions_section];
const child_indent = 4;

const widest_label = Math.max(
	...fields.map((f) => f.label.length + child_indent),
	...sections.map((s) => s.title.length + 2),
);

const widest_summary = Math.max(
	...sections.map((s) => s.hint.length),
);

export function settings_layout(room: number) {
	const label_width = Math.min(widest_label, Math.max(1, room - 12));

	// Two cells each for the cursor and the left choice arrow.
	const value_width = Math.max(1, room - label_width - 4);
	const summaries = value_width >= widest_summary;

	return {
		label_width,
		value_width,
		heading_width: summaries ? label_width : Math.max(1, room - 4),
		indent: Math.min(child_indent, Math.max(0, label_width - 8)),
		summaries,
	};
}

function help_token(word: string) {
	if (/^\/[\w-]+$/.test(word)) return 'function';

	if (/^--[\w-]+$/.test(word)) return 'keyword';

	if (/^(?:\$\w+|[A-Z*][A-Z0-9]*_[A-Z0-9_]+)$/.test(word))
		return 'variable';

	if (
		/^(?:\.{0,2}\/|~\/|[A-Za-z]:\\)/.test(word) ||
		path_language(word)
	)
		return 'string';
}

export function settings_help(
	text: string,
	path?: string,
): Segment[] {
	const segments: Segment[] = [];
	let start = 0;

	for (const match of text.matchAll(/[^\s(),;]+/g)) {
		const at = match.index;

		if (at < start) continue;

		const literal = path && text.startsWith(path, at);
		const word = literal ? path : match[0].replace(/[.:]$/, '');
		const token = literal ? 'string' : help_token(word);

		if (!token) continue;

		if (at > start) segments.push({ text: text.slice(start, at) });
		segments.push({ text: word, token });
		start = at + word.length;
	}

	if (start < text.length) segments.push({ text: text.slice(start) });

	return segments;
}

export function initial_section(
	settings: Settings,
	key?: Field['key'],
) {
	const opened = section_of(key);

	if (opened) settings.folds.set(opened.id, false);

	return key;
}

const general: readonly SettingsRow[] = [
	...fields,
	default_row,
	role_row,
];

function group_rows(group: SettingsGroup): SettingsRow[] {
	return [
		...group.fields,
		...group.rows.map((row) => ({
			...row,
			kind: 'toggle' as const,
			key: `toggle:${row.key}`,
		})),
	];
}

export function settings_page(
	settings: Settings,
	section: SettingsSection,
): SettingsPage | undefined {
	if (!section) return undefined;
	const { extensions } = settings;
	const group = extensions.groups.get(section);

	if (group) {
		const rows = group_rows(group);

		return {
			title: group.label,
			rows,
			empty: rows.length ? '' : group.empty,
			report: group.report,
		};
	}

	const entry = extensions.list.find(
		(item) => switch_key(item.id) === section,
	);

	if (!entry) return undefined;

	const enabled = extensions.switch_row(entry.id, 'Enabled');
	const ungrouped = extensions.ungrouped(entry.id);

	const groups = Array.from(extensions.groups.values()).filter(
		(g) => g.id === entry.id,
	);

	const single =
		!ungrouped.length && groups.length === 1 ? groups[0] : undefined;

	const children = single
		? group_rows(single)
		: [...ungrouped, ...groups];

	const toggle = enabled
		? [{ ...enabled, key: `extension-enabled:${entry.id}` }]
		: [];

	return {
		title: entry.display ?? entry.label,
		rows: [...toggle, ...children],
		empty: single && !children.length ? single.empty : '',
		report: single?.report ?? [],
	};
}

function extension_rows(
	extensions: Settings['extensions'],
	search: string,
): SettingsRow[] {
	const groups = Array.from(extensions.groups.values());
	const owned = new Set(extensions.list.map((entry) => entry.id));

	const entries = extensions.list.flatMap<SettingsRow>((entry) => {
		const sw = extensions.switch_row(entry.id);

		if (!sw) return [];

		const ungrouped = extensions.ungrouped(entry.id);
		const own = groups.filter((g) => g.id === entry.id);

		if (!ungrouped.length && !own.length) return [sw];

		const single =
			!ungrouped.length && own.length === 1 ? own[0] : undefined;

		const pending = entry.active !== entry.enabled;
		const state = entry.enabled ? 'On' : 'Off';
		const detail = single?.hint ?? entry.hint;

		const page: GroupRow = {
			kind: 'group',
			id: entry.id,
			key: sw.key,
			label: sw.label,
			value: `${sw.value} ›`,
			tone: sw.tone,
			hint: pending
				? `Pending: ${state} after /reload. ${detail}`
				: detail,
			terms: own.map((g) => g.label),
		};

		if (!search) return [page];

		return [
			page,
			...ungrouped,
			...(single ? [] : own),
			...own.flatMap((g) => g.fields),
		];
	});

	const standalone = groups.filter((g) => !owned.has(g.id));

	if (!search) return [...entries, ...standalone];

	return [
		...entries,
		...standalone,
		...standalone.flatMap((g) => g.fields),
	];
}

export function settings_rows(
	settings: Settings,
	section: SettingsSection,
	search: string,
): SettingsRow[] {
	const { extensions } = settings;

	const matching = section
		? (settings_page(settings, section)?.rows ?? [])
		: [...general, ...extension_rows(extensions, search)];

	const rows = matching.filter((f) => {
		if (search) {
			if (is_extension(f)) {
				const matches =
					f.label.toLowerCase().includes(search) ||
					('terms' in f &&
						f.terms?.some((t) => t.toLowerCase().includes(search)));

				return (
					matches ||
					(!section &&
						(search === extensions_section.title.toLowerCase() ||
							f.id.toLowerCase().includes(search)))
				);
			}

			if (!f.label.toLowerCase().includes(search)) return false;
		}

		if (
			is_extension(f) ||
			f.kind === 'heading' ||
			f.kind === 'toggle' ||
			f.kind === 'file'
		)
			return true;

		return f.kind === 'pick' || f.kind === 'action'
			? !!settings.catalog
			: f.kind !== 'choice' || settings.choices(f).length > 0;
	});

	return section || search ? rows : with_headings(rows, settings);
}

function with_headings(
	rows: SettingsRow[],
	settings: Settings,
): SettingsRow[] {
	return sections.flatMap<SettingsRow>((s) => {
		const own =
			s.id === 'extensions'
				? rows.filter(is_extension)
				: s.keys.flatMap((key) => rows.filter((r) => r.key === key));

		if (!own.length) return [];
		const folded = settings.folds.has(s.id);

		return [
			{
				kind: 'heading',
				key: `section:${s.id}`,
				label: disclosure_marker(!folded) + s.title,
				hint: folded ? s.hint : '',
				id: s.id,
				count: own.length,
			},
			...own.slice(0, settings.folds.shown(s.id, own.length)),
		];
	});
}

export function turn_section(
	settings: Settings,
	shown: readonly SettingsRow[],
	id: string,
	folded: boolean,
) {
	if (settings.reduce_motion === 'on') {
		settings.folds.set(id, folded);

		return false;
	}

	const sizes = new Map(
		shown.flatMap((r) =>
			r.kind === 'heading' ? [[r.id, r.count] as const] : [],
		),
	);

	settings.folds.turn(id, folded, (key) => sizes.get(key) ?? 0);

	return true;
}

export function settings_actions(
	row: SettingsRow | undefined,
	filter: string,
) {
	return {
		space: !filter,
		arrows:
			row?.kind === 'heading' ||
			row?.kind === 'choice' ||
			row?.kind === 'toggle' ||
			row?.kind === 'extension',
	};
}

export function settings_key_hint(
	row: SettingsRow | undefined,
	state: ReturnType<typeof settings_actions> & {
		editing: boolean;
		section: SettingsSection;
	},
) {
	const move = ['↑↓', 'move'] as const;
	const jump = ['PgUp/PgDn', 'section'] as const;
	const close = ['Esc', 'close'] as const;

	if (state.editing)
		return shortcuts(['Enter', 'save'], ['Esc', 'cancel']);

	if (!state.space)
		return shortcuts(
			move,
			['Enter', row?.kind === 'text' ? 'edit' : 'choose'],
			['Esc', 'clear filter'],
		);

	if (row?.kind === 'heading')
		return shortcuts(move, ['Enter or ←→', 'fold'], jump, close);

	if (row?.kind === 'action')
		return shortcuts(move, ['Enter', 'save'], close);

	const leave = state.section
		? (['Esc', 'back to settings'] as const)
		: close;

	if (row?.kind === 'group' || row?.kind === 'file')
		return shortcuts(
			move,
			['Enter', 'open'],
			!state.section && jump,
			leave,
		);

	if (!row) return shortcuts(leave);

	if (row.kind === 'toggle')
		return shortcuts(move, ['Enter or ←→', 'on/off'], leave);

	return shortcuts(
		move,
		row.kind === 'text'
			? ['Enter', 'edit']
			: state.arrows
				? ['←→', 'change']
				: ['Enter/Space', 'pick'],
		!state.section && jump,
		leave,
	);
}
