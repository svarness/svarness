import type { PinnedWidget } from '@svarness/domain';
import type { Database } from '../db.ts';

export function open_pins(db: Database) {
	const read = db.prepare<
		{ pins_json: string | null },
		[string, string]
	>('SELECT pins_json FROM sessions WHERE workspace = ? AND id = ?');

	const write = db.prepare(
		'UPDATE sessions SET pins_json = ? WHERE workspace = ? AND id = ?',
	);

	return {
		load: (workspace: string, id: string): PinnedWidget[] => {
			const json = read.get(workspace, id)?.pins_json;

			if (!json) return [];

			try {
				const pins: PinnedWidget[] = JSON.parse(json);

				return Array.isArray(pins)
					? pins.filter(
							(p) =>
								typeof p?.source === 'string' &&
								p.args &&
								typeof p.args === 'object',
						)
					: [];
			} catch {
				return [];
			}
		},
		save: (
			workspace: string,
			id: string,
			pins: readonly PinnedWidget[],
		) => {
			write.run(
				pins.length ? JSON.stringify(pins) : null,
				workspace,
				id,
			);
		},
	};
}
