import type { Database } from '../db.ts';

export type SavedModel = {
	provider: string;
	model: string;
	thinking: string;
};

export function open_model_selection(db: Database) {
	const read = db.prepare<SavedModel, [string, string]>(
		'SELECT provider, model, thinking FROM sessions WHERE workspace = ? AND id = ? AND model IS NOT NULL',
	);

	const write =
		db.prepare(`INSERT INTO sessions (workspace,id,provider,model,thinking,title,updated)
		VALUES (?,?,?,?,?,'Untitled',?) ON CONFLICT(workspace,id) DO UPDATE SET
		provider=excluded.provider, model=excluded.model, thinking=excluded.thinking`);

	return {
		load: (workspace: string, id: string) =>
			read.get(workspace, id) ?? undefined,
		save(
			workspace: string,
			id: string,
			{ provider, model, thinking }: SavedModel,
		) {
			write.run(workspace, id, provider, model, thinking, Date.now());
		},
	};
}
