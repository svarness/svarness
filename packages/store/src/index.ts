import type { Database } from './db.ts';
import { open_history_database } from './history/index.ts';
import { database_files } from './location.ts';
import { open_observability_database } from './observability/index.ts';

export type DatabasePair = {
	readonly history: Database;
	readonly observability: Database;
	close(): void;
	[Symbol.dispose](): void;
};

export function open_databases(path?: string): DatabasePair {
	const files = database_files(path);
	const history = open_history_database(files.history);

	try {
		const observability = open_observability_database(
			files.observability,
		);

		const close = () => {
			try {
				observability.close();
			} finally {
				history.close();
			}
		};

		return {
			history,
			observability,
			close,
			[Symbol.dispose]: () => {
				try {
					observability[Symbol.dispose]();
				} finally {
					history[Symbol.dispose]();
				}
			},
		};
	} catch (error) {
		history.close();
		throw error;
	}
}

export {
	compact_database,
	count_rows,
	database_bytes,
	open_database,
	read_sql,
	revision_reader,
	SCHEMA_VERSION,
	type Database,
	type Statement,
} from './db.ts';

export {
	absolute_database_path,
	config_file,
	database_files,
	database_location,
	save_database_path,
	saved_database_path,
	settings_file,
	state_dir,
	storage_dir,
	type DatabaseLocation,
	type DatabaseSource,
} from './location.ts';

export { open_settings, type SettingsStore } from './settings.ts';

export {
	chunk_bytes,
	chunk_text,
	fts_query,
	open_context,
	type Chunk,
} from './context.ts';

export {
	clean_title,
	expired_sessions,
	history_counts,
	max_image_bytes,
	open_history,
	open_history_database,
	trim_undo_data,
	type AgentSummary,
	type History,
	type SavedDraft,
	type SavedModel,
	type SessionRef,
	type SessionSummary,
	type TitleSource,
} from './history/index.ts';

export {
	matched_response,
	max_error_chars,
	max_payload_chars,
	model_history_text,
	observe_mail,
	observe_model,
	open_observability,
	open_observability_database,
	percentile,
	prompt_preview_limit,
	redaction_snapshot,
	retention_days,
	retention_events,
	type Delivery,
	type EvalLabel,
	type ModelHistory,
	type ObservabilityOptions,
	type ObservabilityStore,
	type ObservedScope,
	type Redact,
	type UsageReport,
} from './observability/index.ts';
