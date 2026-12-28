import { hash } from 'node:crypto';
import type { SQLTagStore } from 'node:sqlite';
import { member_alias } from '../identity.ts';
import { init_posts, insert_post, open_posts } from '../posts.ts';
import type {
	DirectMessage,
	RoomMember,
	RoomParticipant,
	RoomRecord,
	RoomSnapshot,
	RoomStore,
} from '../types.ts';
import { everyone, open_db, write } from './db.ts';
import { init_listening, listening_store } from './listening.ts';

const schema = `
	CREATE TABLE IF NOT EXISTS read_marks (
		session TEXT NOT NULL,
		destination TEXT NOT NULL,
		total INTEGER NOT NULL,
		PRIMARY KEY(session, destination)
	);
	CREATE TABLE IF NOT EXISTS direct_messages (
		sender TEXT NOT NULL,
		recipient TEXT NOT NULL,
		text TEXT NOT NULL,
		time INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS direct_pair ON direct_messages(sender, recipient);
	CREATE TABLE IF NOT EXISTS rooms (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		coordinator TEXT NOT NULL,
		UNIQUE (coordinator, name),
		FOREIGN KEY (id, coordinator) REFERENCES room_members(room, id)
			DEFERRABLE INITIALLY DEFERRED
	);
	CREATE TABLE IF NOT EXISTS room_members (
		room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
		id TEXT NOT NULL,
		kind TEXT NOT NULL,
		name TEXT NOT NULL,
		workspace TEXT NOT NULL,
		alias TEXT NOT NULL,
		owner TEXT,
		PRIMARY KEY (room, id),
		UNIQUE (room, alias)
	);
	CREATE INDEX IF NOT EXISTS room_members_by_session ON room_members(id, room);
	CREATE TABLE IF NOT EXISTS active_rooms (
		session TEXT PRIMARY KEY,
		room TEXT NOT NULL,
		FOREIGN KEY (room, session) REFERENCES room_members(room, id) ON DELETE CASCADE
	);
`;

type RosterRow = Omit<RoomMember, 'owner'> & {
	owner: string | null;
	room: string;
	title: string;
	coordinator: string;
	selected: string | null;
	listening: string | null;
	detail: string | null;
};

function selection(sql: SQLTagStore, session: string) {
	// SAFETY: m.* supplies the member columns; the three left joins can return null.
	const rows = sql.all`
		SELECT m.*, r.name AS title, r.coordinator, a.room AS selected,
			l.room AS listening, duty.detail
		FROM room_members mine JOIN rooms r ON mine.room = r.id
		JOIN room_members m ON m.room = r.id
		LEFT JOIN active_rooms a ON a.session = mine.id AND a.room = r.id
		LEFT JOIN room_listening l ON l.room = r.id
		LEFT JOIN room_responsibilities duty ON duty.room = m.room AND duty.member = m.id
		WHERE mine.id = ${session} ORDER BY r.rowid, m.rowid` as RosterRow[];

	const rooms: RoomRecord[] = [];
	let current: RoomRecord | undefined;

	for (const row of rows) {
		const {
			room,
			title,
			coordinator,
			selected,
			owner,
			listening,
			detail,
			...member
		} = row;

		let record = rooms.at(-1);

		if (record?.id !== room) {
			record = { id: room, name: title, coordinator, members: [] };

			if (listening) record.listening = true;
			rooms.push(record);

			if (selected !== null) current = record;
		}

		if (detail) member.responsibility = detail;
		record.members.push(
			owner === null ? member : { ...member, owner },
		);
	}

	return { rooms, current };
}

function add_member(
	sql: SQLTagStore,
	room: string,
	member: RoomMember,
) {
	const { id, kind, name, workspace, alias, owner } = member;

	if (alias === everyone)
		throw new Error(`@${everyone} addresses the whole room.`);
	sql.run`INSERT INTO room_members (room, id, kind, name, workspace, alias, owner)
		VALUES (${room}, ${id}, ${kind}, ${name}, ${workspace}, ${alias}, ${owner ?? null})`;
}

// The caller owns the transaction and decides whether to change selection.
export function insert_room(sql: SQLTagStore, room: RoomRecord) {
	sql.run`INSERT INTO rooms (id, name, coordinator)
		VALUES (${room.id}, ${room.name}, ${room.coordinator})`;

	for (const member of room.members) add_member(sql, room.id, member);
}

function reconcile(sql: SQLTagStore, snapshot: RoomSnapshot) {
	for (const { post, recipient, state } of snapshot.deliveries) {
		if (state === 'claimed') continue;
		// A late unconfirmed dispatch can become pending once. A later
		// package claim must never be reset by the same host snapshot.
		sql.run`UPDATE room_deliveries SET state = ${state}, legacy_claim = 0
			WHERE post = ${post} AND recipient = ${recipient} AND legacy_claim = 1`;
	}
}

function import_snapshot(
	sql: SQLTagStore,
	snapshot: RoomSnapshot,
	mask: (text: string) => string,
) {
	sql.db.exec(
		'CREATE TABLE IF NOT EXISTS imported (source TEXT PRIMARY KEY)',
	);
	const result = sql.run`INSERT INTO imported VALUES (${snapshot.source}) ON CONFLICT DO NOTHING`;

	if (!result.changes) return reconcile(sql, snapshot);

	for (const room of snapshot.rooms) insert_room(sql, room);

	for (const { session, room } of snapshot.selections)
		sql.run`INSERT INTO active_rooms (session, room) VALUES (${session}, ${room})`;

	for (const post of snapshot.posts) insert_post(sql, post, mask);

	for (const { post, recipient, state } of snapshot.deliveries)
		sql.run`INSERT INTO room_deliveries (post, recipient, state, legacy_claim)
			VALUES (${post}, ${recipient}, ${state}, ${Number(state === 'claimed')})`;
}

export function open_store(
	config_dir: string,
	mask: (text: string) => string,
	handoff: () => RoomSnapshot,
	human: RoomParticipant,
): RoomStore & { close: () => void } {
	const snapshot = handoff();

	if (snapshot.format !== 1)
		throw new Error('Unsupported channel snapshot format.');
	const { source } = snapshot;
	const file = `rooms-${hash('sha256', source)}.db`;
	const connect = () => open_db(config_dir, file);
	const db = connect();

	try {
		const sql = db.createTagStore();

		function join(
			room: string,
			members: Pick<RoomMember, 'alias'>[],
		) {
			const alias = member_alias(members, human.name, everyone);
			const member = { ...human, alias };
			add_member(sql, room, member);

			return member;
		}

		write(db, () => {
			db.exec(schema);
			init_posts(db);
			init_listening(sql);
			import_snapshot(sql, snapshot, mask);

			const missing = sql.all`SELECT id FROM rooms r WHERE NOT EXISTS
					(SELECT 1 FROM room_members WHERE room = r.id AND kind = 'human')`;

			for (const { id } of missing) {
				// SAFETY: room_members.alias is TEXT NOT NULL.
				const members =
					sql.all`SELECT alias FROM room_members WHERE room = ${id}` as {
						alias: string;
					}[];

				join(String(id), members);
			}
		});

		const select: RoomStore['select'] = (session, room) => {
			if (room === undefined)
				sql.run`DELETE FROM active_rooms WHERE session = ${session}`;
			else
				sql.run`INSERT INTO active_rooms (session, room) VALUES (${session}, ${room})
					ON CONFLICT (session) DO UPDATE SET room = excluded.room`;
		};

		const listening = listening_store(sql, mask);

		return {
			...open_posts(sql, mask, connect),
			...listening,
			close: () => db[Symbol.dispose](),
			unread(self) {
				// Both histories are append-only. Count incoming rows, not delivery receipts.
				const rows = sql.all`WITH incoming(destination, total) AS (
					SELECT 'room:' || p.room, count(*) FROM room_posts p
					JOIN room_members m ON p.room = m.room AND m.id = ${self}
					WHERE p.role = 'assistant' OR (p.role IS NULL AND p.sender != ${self})
					GROUP BY p.room
					UNION ALL
					SELECT 'direct:' || sender, count(*) FROM direct_messages
					WHERE recipient = ${self} GROUP BY sender
				)
				SELECT i.destination, i.total, i.total - coalesce(m.total, 0) AS unread
				FROM incoming i LEFT JOIN read_marks m ON m.session = ${self} AND m.destination = i.destination
				WHERE i.total > coalesce(m.total, 0)`;

				return new Map(
					rows.map((row) => [
						String(row.destination),
						{ total: Number(row.total), count: Number(row.unread) },
					]),
				);
			},
			mark_read(self, destination, total) {
				sql.run`INSERT INTO read_marks VALUES (${self}, ${destination}, ${total})
					ON CONFLICT(session, destination) DO UPDATE SET total = excluded.total
					WHERE excluded.total > read_marks.total`;
			},
			save_direct(sender, recipient, text) {
				sql.run`INSERT INTO direct_messages (sender, recipient, text, time) VALUES (${sender}, ${recipient}, ${mask(text)}, ${Date.now()})`;
			},
			direct_history(self, peer) {
				// SAFETY: the projection matches the three non-null columns in direct_messages.
				return sql.all`SELECT sender, time, text FROM direct_messages
					WHERE (sender = ${self} AND recipient = ${peer})
					OR (sender = ${peer} AND recipient = ${self}) ORDER BY rowid` as DirectMessage[];
			},
			revision() {
				if (
					sql.get`SELECT 1 FROM room_deliveries WHERE legacy_claim = 1 LIMIT 1`
				) {
					const next = handoff();

					if (next.source !== source || next.format !== 1)
						throw new Error(
							'Channel snapshot changed source or format.',
						);
					write(db, () => reconcile(sql, next));
				}

				// data_version sees other connections; total_changes sees ours.
				const row = sql.get`SELECT data_version + total_changes() AS revision
					FROM pragma_data_version`;

				return Number(row!.revision);
			},
			list: (session) => selection(sql, session).rooms,
			selection: (session) => selection(sql, session),
			active(session) {
				const row = sql.get`SELECT room FROM active_rooms WHERE session = ${session}`;

				// SAFETY: active_rooms.room is TEXT NOT NULL when a row exists.
				return row?.room as string | undefined;
			},
			select,
			create(name, member) {
				return write(db, () => {
					const room = {
						id: crypto.randomUUID(),
						name,
						coordinator: member.id,
						listening: true,
						members: [member],
					};

					insert_room(sql, room);
					room.members.push(join(room.id, room.members));
					select(member.id, room.id);

					return room;
				});
			},
			invite(room, member) {
				write(db, () => {
					add_member(sql, room, member);

					if (member.responsibility)
						listening.responsibility(
							room,
							member.id,
							member.responsibility,
						);
				});
			},
			rename(room, name) {
				sql.run`UPDATE rooms SET name = ${name} WHERE id = ${room}`;
			},
			remove(room, member) {
				sql.run`DELETE FROM room_members WHERE room = ${room} AND id = ${member}`;
			},
			delete(room) {
				sql.run`DELETE FROM rooms WHERE id = ${room}`;
			},
		};
	} catch (error) {
		db.close();
		throw error;
	}
}
