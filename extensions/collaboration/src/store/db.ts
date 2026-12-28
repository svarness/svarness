import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const everyone = 'all';
export const coordinator = 'coordinator';

export function open_db(config_dir: string, file: string) {
	const dir = join(config_dir, 'collaboration');
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const path = join(dir, file);
	closeSync(openSync(path, 'a', 0o600));

	return new DatabaseSync(path, { timeout: 5000 });
}

export function write<T>(db: DatabaseSync, run: () => T): T {
	db.exec('BEGIN IMMEDIATE');

	try {
		const result = run();
		db.exec('COMMIT');

		return result;
	} catch (error) {
		if (db.isTransaction) db.exec('ROLLBACK');
		throw error;
	}
}
