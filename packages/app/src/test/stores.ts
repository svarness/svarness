import { open_databases, type Redact } from '@svarness/store';
import { onTestFinished } from 'vite-plus/test';
import { open_session_stores } from '../open-stores.ts';

export function test_stores({
	database = ':memory:',
	redact = (text) => text,
}: { database?: string; redact?: Redact } = {}) {
	const dbs = open_databases(database);
	onTestFinished(() => dbs[Symbol.dispose]());
	const stores = open_session_stores(dbs, () => false, redact);

	return { dbs, db: dbs.history, ...stores };
}
