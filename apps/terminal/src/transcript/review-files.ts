import type { FileChange } from '@svarness/domain/harness-api';
import {
	parsePatch,
	structuredPatch,
	type StructuredPatch,
} from 'diff';

type ReviewLine = {
	tone: 'accent' | 'muted' | 'success' | 'danger' | 'warning';
	content: string;
};

export type Entry = {
	path: string;
	source: string;
	rows(): readonly ReviewLine[];
};

function lines(patch: StructuredPatch): ReviewLine[] {
	const rows: ReviewLine[] = [];

	for (const hunk of patch.hunks) {
		const { oldStart, oldLines, newStart, newLines } = hunk;

		const width = String(
			Math.max(oldStart + oldLines - 1, newStart + newLines - 1),
		).length;

		let before = oldStart;
		let after = newStart;
		rows.push({
			tone: 'accent',
			content: `@@ -${oldLines ? oldStart : oldStart - 1},${oldLines} +${newLines ? newStart : newStart - 1},${newLines} @@`,
		});

		for (const line of hunk.lines) {
			if (line.startsWith('\\')) {
				rows.push({ tone: 'muted', content: line });
				continue;
			}

			const added = line.startsWith('+');
			const removed = line.startsWith('-');
			const left = (added ? '' : String(before++)).padStart(width);
			const right = (removed ? '' : String(after++)).padStart(width);
			rows.push({
				tone: added ? 'success' : removed ? 'danger' : 'muted',
				content: `${left} ${right} ${line[0]} ${line.slice(1)}`,
			});
		}
	}

	return rows.length
		? rows
		: [
				{
					content: 'No content changes recorded.',
					tone: 'muted',
				},
			];
}

export function recorded(change: Readonly<FileChange>): Entry {
	const { path, status, error, omitted } = change;

	return {
		path,
		source: `Reply snapshot • ${status}`,
		rows() {
			const rows: ReviewLine[] = [];

			if (error) rows.push({ content: error, tone: 'danger' });

			if (omitted) {
				rows.push({
					tone: 'warning',
					content: 'File contents omitted from history.',
				});

				return rows;
			}

			const before = change.before;

			if (before === null)
				rows.push({
					tone: 'accent',
					content: 'New file',
				});

			return rows.concat(
				lines(
					structuredPatch(
						path,
						path,
						before ?? '',
						change.after,
						'',
						'',
						{ context: 3 },
					),
				),
			);
		},
	};
}

/** A patch in a reply is not evidence that the edits were applied. */
export function fenced_diffs(text: string): Entry[] {
	const entries: Entry[] = [];

	for (const block of text.matchAll(
		/^```(?:diff|patch)[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gim,
	)) {
		try {
			for (const patch of parsePatch(block[1])) {
				const name =
					patch.newFileName === '/dev/null'
						? patch.oldFileName
						: patch.newFileName;

				if (!name || !patch.hunks.length) continue;
				entries.push({
					path: name.replace(/^[ab]\//, ''),
					source: 'Reply text • patch',
					rows: () => lines(patch),
				});
			}
		} catch {
			// A fenced example may be incomplete. Other blocks remain reviewable.
		}
	}

	return entries;
}
