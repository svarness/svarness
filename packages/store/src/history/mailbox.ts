import type { Mail } from '@svarness/domain';
import type { Database } from '../db.ts';
import { stored_user_command } from './transcript.ts';

export function open_mailbox(db: Database) {
	const read = db.prepare<
		{ id: string; message_json: string; deliveries_json: string },
		[string, string]
	>(`SELECT id, message_json, deliveries_json FROM team_mail
		WHERE workspace = ? AND session_id = ? ORDER BY rowid`);

	const write = db.prepare(`INSERT INTO team_mail
		(workspace, session_id, id, message_json, deliveries_json)
		SELECT workspace, id, ?, ?, ? FROM sessions WHERE workspace = ? AND id = ?
		ON CONFLICT(workspace, session_id, id) DO UPDATE SET deliveries_json = excluded.deliveries_json`);

	return {
		load(workspace: string, session: string): Mail[] {
			return read
				.all(workspace, session)
				.map(({ id, message_json, deliveries_json }) => ({
					id,
					...JSON.parse(message_json),
					deliveries: JSON.parse(deliveries_json),
				}));
		},
		save(
			workspace: string,
			session: string,
			{ id, deliveries, commands, ...message }: Mail,
		) {
			const payload = {
				...message,
				commands: commands?.map(stored_user_command),
			};

			return (
				write.run(
					id,
					JSON.stringify(payload),
					JSON.stringify(deliveries),
					workspace,
					session,
				).changes > 0
			);
		},
	};
}
