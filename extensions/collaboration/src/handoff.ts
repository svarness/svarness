import { userInfo } from 'node:os';
import { coordinator, everyone, open_db, write } from './store/db.ts';
import { open_store } from './store/index.ts';
import type { RoomHost, RoomMessaging } from './types.ts';

// The host binds to this ID even if the process exits before import.
function destination(config_dir: string) {
	using db = open_db(config_dir, 'destination.db');

	return write(db, () => {
		db.exec(
			'CREATE TABLE IF NOT EXISTS destination (id TEXT PRIMARY KEY)',
		);
		const sql = db.createTagStore();
		const saved = sql.get`SELECT id FROM destination`;

		if (saved) {
			// SAFETY: this table stores only the UUID string inserted below.
			return saved.id as string;
		}

		const id = crypto.randomUUID();
		sql.run`INSERT INTO destination VALUES (${id})`;

		return id;
	});
}

export function connect_rooms(
	config_dir: string,
	messaging: RoomMessaging,
) {
	const { handoff, redact } = messaging;
	const id = destination(config_dir);

	const local = open_store(config_dir, redact, () => handoff(id), {
		id: 'human:' + id,
		name: userInfo().username,
		kind: 'human',
		workspace: '',
	});

	// Copy only the transport the rooms need.
	const host: RoomHost = {
		store: local,
		classify: messaging.classify,
		coordinator,
		everyone,
		self: messaging.self,
		retain: messaging.retain,
		agents: messaging.agents,
		request: messaging.request,
		parts: messaging.parts,
		local_ids: messaging.local_ids,
		peers: messaging.peers,
		lifetime: messaging.lifetime,
		deliver: messaging.deliver,
		record: messaging.record,
		notify: messaging.notify,
	};

	return { host, close: local.close };
}
