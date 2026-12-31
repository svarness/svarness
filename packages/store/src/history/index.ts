import { open_database, read_sql, type Database } from '../db.ts';
import { resolve_database_file } from '../location.ts';
import { open_agents } from './agents.ts';
import { open_branches } from './branches.ts';
import { draft_library } from './draft-library.ts';
import { open_mailbox } from './mailbox.ts';
import { open_model_selection } from './model-selection.ts';
import { open_pins } from './pins.ts';
import { open_search } from './search.ts';
import { open_titles } from './titles.ts';
import { open_transcript } from './transcript.ts';

const history_schema = read_sql(
	new URL('./schema.sql', import.meta.url),
);

export function open_history_database(path?: string): Database {
	return open_database(
		resolve_database_file(path, 'history.db'),
		history_schema,
	);
}

export type { AgentSummary } from './agents.ts';

export type { SavedDraft } from './draft-library.ts';

export type { SavedModel } from './model-selection.ts';

export {
	expired_sessions,
	history_counts,
	trim_undo_data,
	type SessionRef,
} from './retention.ts';

export type { SessionSummary } from './search.ts';

export { clean_title, type TitleSource } from './titles.ts';

export { max_image_bytes } from './transcript.ts';

export type History = ReturnType<typeof open_history>;

export function open_history(db: Database) {
	const titles = open_titles(db);
	const finder = open_search(db);
	const pins = open_pins(db);
	const { save, load } = open_transcript(db, titles);
	const agents = open_agents(db, save);

	return {
		save,
		library: (workspace: string) => draft_library(db, workspace),
		selection: open_model_selection(db),
		mailbox: open_mailbox(db),
		save_agent: agents.save,
		saved_agent: agents.identity,
		hide_agent: agents.hide,
		agents: agents.list,
		agent_descendants: agents.descendants,
		remove: agents.remove,
		set_title: titles.set,
		title: titles.get,
		names: titles.names,
		save_pins: pins.save,
		load_pins: pins.load,
		branch: open_branches(db, titles, save),
		list: finder.list,
		search_messages: finder.search_messages,
		prompts: finder.user_prompts,
		prompt_context: finder.prompt_context,
		assistant_text: finder.assistant_text,
		load,
	};
}
