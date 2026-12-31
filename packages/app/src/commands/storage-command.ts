import { size_text } from '@svarness/presentation';
import type { DatabaseSource } from '@svarness/store';
import type { AppServices } from '../services.ts';
import { data_section } from '../settings/sections.ts';
import type { StorageReport } from '../storage.ts';
import { argument_choices } from './commands.ts';

const usage = 'Usage: /storage [compact]';

const source_text: Record<DatabaseSource, string> = {
	environment: 'SVARNESS_DB_PATH',
	saved: 'saved setting',
	default: 'default',
};

function storage_report({
	location,
	bytes,
	history,
	activity,
}: StorageReport) {
	return {
		title: 'Storage',
		summary: bytes ? size_text(bytes) + ' on disk' : 'In memory',
		sections: [
			{
				text:
					location.path + ' (' + source_text[location.source] + ')',
			},
			{ title: 'Conversation history', rows: history },
			{ title: 'Activity', rows: activity },
		],
		actions: [
			{
				command: `F2 → ${data_section.title}`,
				description: 'Set retention limits',
			},
			{
				command: '/storage compact',
				description: 'Reclaim space after deleting rows',
			},
		],
	};
}

export function storage_notice(
	services: Pick<AppServices, 'storage'> | undefined,
	args: string,
) {
	const storage = services?.storage;

	if (!storage) throw new Error('Storage unavailable.');

	const word = args.trim();

	if (word && word !== 'compact') throw new Error(usage);

	if (!word) return storage_report(storage.report());

	try {
		const { before, after } = storage.compact();

		return `Compacted the database: ${size_text(before)} to ${size_text(after)}.`;
	} catch (error) {
		throw new Error(
			`Could not compact the database. Another svarness session may be using it; try again when it is idle. ${error instanceof Error ? error.message : ''}`.trim(),
		);
	}
}

export const storage_completion = argument_choices([
	{
		id: 'compact',
		label: 'compact',
		description: 'Rewrite the file so deleted rows free disk space',
	},
]);
