import {
	open_context,
	open_history,
	open_observability,
	type DatabasePair,
	type ObservabilityOptions,
	type Redact,
} from '@svarness/store';
import type { SessionStores } from './session/services.svelte.ts';

export type StoreDatabases = Pick<
	DatabasePair,
	'history' | 'observability'
>;

export function open_session_stores(
	dbs: StoreDatabases,
	auto_name: () => boolean,
	redact: Redact,
	retention?: Pick<ObservabilityOptions, 'days' | 'events'>,
): SessionStores {
	return {
		transaction: (run, mode) => dbs.history.transaction(run, mode)(),
		history: open_history(dbs.history),
		context: open_context(dbs.observability),
		observability: open_observability(dbs.observability, {
			redact,
			...retention,
		}),
		auto_name,
	};
}
