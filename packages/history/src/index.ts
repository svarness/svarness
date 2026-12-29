import { apply_schema, type Database } from '@svarness/sqlite';
import { open_agents } from './agents.ts';
import { open_branches } from './branches.ts';
import { handoff_channels } from './channel-handoff.ts';
import { draft_library } from './draft-library.ts';
import { open_mailbox } from './mailbox.ts';
import { history_schema, migrations } from './migrations.ts';
import { open_model_selection } from './model-selection.ts';
import { open_pins } from './pins.ts';
import { open_search } from './search.ts';
import { open_titles } from './titles.ts';
import { open_transcript } from './transcript.ts';

export type { AgentSummary } from './agents.ts';

export function legacy_data(
	db: Database,
	key: string,
	destination: string,
) {
	if (key === 'collaboration')
		return handoff_channels(db, destination);
	throw new Error('Unknown legacy data: ' + key);
}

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
	apply_schema(db, 'history', 11, history_schema, migrations);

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
