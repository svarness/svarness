import type { SQLTagStore } from 'node:sqlite';
import type { ListeningStore, RoomPost } from '../types.ts';

const listening_schema = `
	CREATE TABLE IF NOT EXISTS room_listening (
		room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE
	);
	CREATE TABLE IF NOT EXISTS room_responsibilities (
		room TEXT NOT NULL,
		member TEXT NOT NULL,
		detail TEXT NOT NULL,
		PRIMARY KEY(room, member),
		FOREIGN KEY(room, member) REFERENCES room_members(room, id) ON DELETE CASCADE
	);
	CREATE TABLE IF NOT EXISTS room_listeners (
		room TEXT NOT NULL REFERENCES room_listening(room) ON DELETE CASCADE,
		member TEXT NOT NULL,
		post TEXT NOT NULL REFERENCES room_posts(id) ON DELETE CASCADE,
		PRIMARY KEY(member, post),
		FOREIGN KEY(room, member) REFERENCES room_members(room, id) ON DELETE CASCADE
	);
`;

// Backfill once, before installing the default for new and imported rooms.
// Repeating the backfill on startup would undo /room listen off.
export function init_listening(sql: SQLTagStore) {
	sql.db.exec(listening_schema);

	if (
		sql.get`SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'listen_on_create'`
	)
		return;
	sql.db.exec(`
		INSERT OR IGNORE INTO room_listening (room) SELECT id FROM rooms;
		CREATE TRIGGER listen_on_create AFTER INSERT ON rooms
		BEGIN
			INSERT INTO room_listening (room) VALUES (NEW.id);
		END;
	`);
}

// Snapshot listeners in the same transaction as the post. They aren't
// recipients: a quiet read must not produce a delivery receipt or a reply.
export function queue_listeners(sql: SQLTagStore, post: RoomPost) {
	const { room, id } = post;

	if (!sql.get`SELECT 1 FROM room_listening WHERE room = ${room}`)
		return;
	// A requester's answer already travels back up the chain. The session
	// carrying a human message isn't the author and may itself be a listener.
	sql.run`WITH RECURSIVE chain(id, sender, role, reply_to) AS (
		SELECT id, sender, role, reply_to FROM room_posts WHERE id = ${id}
		UNION
		SELECT p.id, p.sender, p.role, p.reply_to FROM room_posts p
		JOIN chain c ON p.id = c.reply_to WHERE p.room = ${room}
	)
	INSERT INTO room_listeners (room, member, post)
	SELECT m.room, m.id, ${id} FROM room_members m
	WHERE m.room = ${room} AND m.kind != 'human'
	AND NOT EXISTS (SELECT 1 FROM room_deliveries d WHERE d.post = ${id} AND d.recipient = m.id)
	AND NOT EXISTS (SELECT 1 FROM chain c WHERE c.role = 'assistant' AND c.sender = m.id)`;
}

export function listening_store(
	sql: SQLTagStore,
	mask: (text: string) => string,
): ListeningStore {
	return {
		listen(room, enabled) {
			if (enabled)
				sql.run`INSERT INTO room_listening VALUES (${room}) ON CONFLICT DO NOTHING`;
			else sql.run`DELETE FROM room_listening WHERE room = ${room}`;
		},
		responsibility(room, member, text) {
			if (!text)
				sql.run`DELETE FROM room_responsibilities WHERE room = ${room} AND member = ${member}`;
			else
				sql.run`INSERT INTO room_responsibilities (room, member, detail)
				VALUES (${room}, ${member}, ${mask(text)})
				ON CONFLICT(room, member) DO UPDATE SET detail = excluded.detail`;
		},
		waiting(member) {
			return sql.all`SELECT post FROM room_listeners WHERE member = ${member} ORDER BY rowid`.map(
				(row) => String(row.post),
			);
		},
		take_listener(member, post) {
			const result = sql.run`DELETE FROM room_listeners WHERE member = ${member} AND post = ${post}`;

			return result.changes === 1;
		},
	};
}
