import {
	database_location,
	save_database_path,
	saved_database_path,
	type DatabaseLocation,
	type DatabaseSource,
} from '@svarness/store';

export type DatabaseView = {
	location: DatabaseLocation;
	saved?: string;
	save(path: string | undefined): string | undefined;
};

export function database_view(
	location: DatabaseLocation = database_location(),
): DatabaseView {
	return {
		location,
		saved: saved_database_path(),
		save: (path) => {
			save_database_path(path);

			return saved_database_path();
		},
	};
}

const source_label: Record<DatabaseSource, string> = {
	environment: 'the SVARNESS_DB_PATH environment variable',
	saved: 'the saved setting',
	default: 'the default',
};

const days_options = (days: string[]) =>
	days.map((n) => ({ value: n, label: `${n} days` }));

export const storage_fields = [
	{
		key: 'database_path',
		label: 'Database folder',
		hint: 'Folder for history.db and observability.db. Used from /reload or the next start; existing files are not moved or copied. SVARNESS_DB_PATH overrides it.',
		kind: 'text',
		placeholder: 'default',
	},
	{
		key: 'session_days',
		label: 'Keep sessions for',
		hint: 'Sessions not used for this long are deleted at startup, with their turns, messages and usage rows. Never the open session, one with a pinned widget, or one whose agent was used inside the limit. Forever deletes nothing. Run /storage compact to shrink the file afterwards.',
		kind: 'choice',
		options: [
			...days_options(['30', '90', '180', '365']),
			{ value: '0', label: 'Forever' },
		],
	},
	{
		key: 'undo_days',
		label: 'Keep undo data for',
		hint: "A turn's saved file contents, which /undo and diffs read, are dropped at startup from sessions not used for this long; the session stays. Forever keeps them as long as the session.",
		kind: 'choice',
		options: [
			...days_options(['7', '30', '90', '180']),
			{ value: '0', label: 'Forever' },
		],
	},
] as const;

export function row_hint(
	row: { key?: string; hint: string },
	view: DatabaseView | undefined,
) {
	if (row.key !== 'database_path' || !view) return row.hint;

	const { path, source } = view.location;

	return `${row.hint} In use: ${path}, from ${source_label[source]}.`;
}
