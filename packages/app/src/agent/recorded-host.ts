import type { SavedModel } from '@svarness/store';
import type { ScopeOptions } from './ports.ts';
import {
	create_child_sessions,
	type AgentRecording,
} from './sessions.ts';
import type { child_models } from './team-models.ts';

type ChildSaves = ReturnType<typeof create_child_sessions>;

type RecordedScopeOptions = ReturnType<
	NonNullable<ScopeOptions['children']>
>;

// Each coordinator has its own namespace for child names and mail IDs.
export function recorded_host(
	record: AgentRecording,
	find: Parameters<typeof create_child_sessions>[1],
	models: ReturnType<typeof child_models>,
	defaults?: SavedModel,
) {
	const saves = create_child_sessions(record, find);
	const children = new Map<string, ChildSaves>();

	const options: RecordedScopeOptions = {
		mail_history: saves.mail_history,
		session_of: (name) =>
			find(name) ? saves.session_of(name) : undefined,
		models: () => models.choices(defaults),
		model_for: saves.model_for((agent, session) =>
			models.model_for(agent, session, defaults),
		),
		on_turn_end(child) {
			saves.turn_ended(child.name);
			// A child can finish before its parent's first saved turn.
			children.get(child.name)?.saved_coordinator();
		},
		children(name, lookup) {
			const id = saves.session_of(name);

			const child = recorded_host(
				{ ...record, session: () => id },
				lookup,
				models,
				saves.selection_of(name),
			);

			children.set(name, child.saves);

			return child.options;
		},
	};

	return {
		options,
		saves: {
			...saves,
			saved_coordinator() {
				saves.saved_coordinator();

				for (const child of children.values())
					child.saved_coordinator();
			},
			saved_status(id: string, name: string) {
				const direct = saves.saved_status(id, name);

				if (direct) return direct;

				for (const child of children.values()) {
					const status = child.saved_status(id, name);

					if (status) return status;
				}

				return undefined;
			},
		},
	};
}
