import { day_ms } from '@svarness/domain';
import {
	compact_database,
	database_bytes,
	expired_sessions,
	history_counts,
	trim_undo_data,
	type DatabaseLocation,
	type SessionRef,
} from '@svarness/store';
import type { StoreDatabases } from './open-stores.ts';
import type { SessionStores } from './session/services.svelte.ts';

export type StorageReport = {
	location: DatabaseLocation;
	bytes: number;
	history: { label: string; value: number }[];
	activity: { label: string; value: number }[];
};

export type StorageServices = {
	report(): StorageReport;
	compact(): { before: number; after: number };
};

export function storage_services(
	dbs: StoreDatabases,
	location: DatabaseLocation,
	stores: SessionStores,
): StorageServices {
	return {
		report() {
			const history = history_counts(dbs.history);
			const activity = stores.observability.counts();

			return {
				location,
				bytes:
					database_bytes(dbs.history) +
					database_bytes(dbs.observability),
				history: [
					{ label: 'Sessions', value: history.sessions },
					{ label: 'Turns', value: history.turns },
					{ label: 'Messages', value: history.messages },
				],
				activity: [
					{
						label: 'Observability events',
						value: activity.events,
					},
					{ label: 'Model requests', value: activity.requests },
					{ label: 'Tool calls', value: activity.tools },
					{
						label: 'Side requests',
						value: activity.side_requests,
					},
				],
			};
		},
		compact() {
			const history = compact_database(dbs.history);
			const observability = compact_database(dbs.observability);

			return {
				before: history.before + observability.before,
				after: history.after + observability.after,
			};
		},
	};
}

export type SessionRetention = {
	session_days: number;
	undo_days: number;
};

export type Spared = readonly SessionRef[];

export function prune_sessions(
	dbs: StoreDatabases,
	stores: SessionStores,
	retention: SessionRetention,
	keep: Spared,
	now = Date.now(),
) {
	const { doomed, undo } = dbs.history.transaction(() => {
		const expired = expired_sessions(
			dbs.history,
			retention.session_days,
			now,
			keep,
		);

		for (const { workspace, id } of expired)
			stores.history.remove(workspace, id);

		return {
			doomed: expired,
			undo: trim_undo_data(
				dbs.history,
				retention.undo_days,
				now,
				keep,
			),
		};
	})();

	for (const { workspace, id } of doomed) {
		stores.context.remove_session(workspace, id);
		stores.observability.remove_session(workspace, id);
	}

	return {
		sessions: doomed.length,
		undo,
	};
}

export function prune_at_startup(
	dbs: StoreDatabases,
	workspace: string,
	stores: SessionStores,
	retention: SessionRetention,
	keep: Spared,
) {
	try {
		stores.observability.prune();
	} catch {}

	try {
		stores.context.purge(workspace, 7 * day_ms);
	} catch {}

	try {
		prune_sessions(dbs, stores, retention, keep);
	} catch {}
}
