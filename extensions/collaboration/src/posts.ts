import type {
	DatabaseSync,
	SQLOutputValue,
	SQLTagStore,
} from 'node:sqlite';
import type { ExtensionJson } from 'svarness';
import * as v from 'valibot';
import { everyone, write } from './store/db.ts';
import { queue_listeners } from './store/listening.ts';
import type {
	ChannelOutcome,
	ChannelPost,
	ReplyParts,
	RoomPost,
	RoomStore,
} from './types.ts';

export function init_posts(db: DatabaseSync) {
	db.exec(`
		CREATE TABLE IF NOT EXISTS room_posts (
			id TEXT PRIMARY KEY,
			room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
			sender TEXT NOT NULL,
			author TEXT NOT NULL,
			target TEXT NOT NULL,
			text TEXT NOT NULL,
			time INTEGER NOT NULL,
			reply_to TEXT,
			plan_json TEXT,
			role TEXT
		);
		CREATE INDEX IF NOT EXISTS room_posts_by_room ON room_posts(room);
		CREATE TABLE IF NOT EXISTS room_post_parts (
			post TEXT PRIMARY KEY REFERENCES room_posts(id) ON DELETE CASCADE,
			parts_json TEXT NOT NULL
		);
		CREATE TABLE IF NOT EXISTS room_deliveries (
			post TEXT NOT NULL REFERENCES room_posts(id) ON DELETE CASCADE,
			recipient TEXT NOT NULL,
			state TEXT NOT NULL,
			legacy_claim INTEGER NOT NULL DEFAULT 0,
			claim_pid INTEGER,
			PRIMARY KEY (post, recipient)
		);
		CREATE INDEX IF NOT EXISTS room_inbox ON room_deliveries(recipient, state);
		CREATE INDEX IF NOT EXISTS legacy_claims ON room_deliveries(legacy_claim) WHERE legacy_claim = 1;
		CREATE TRIGGER IF NOT EXISTS cancel_room_deliveries AFTER DELETE ON room_members
		BEGIN
			DELETE FROM room_deliveries
			WHERE recipient = OLD.id AND state IN ('pending', 'claimed')
			AND post IN (SELECT id FROM room_posts WHERE room = OLD.room);
		END;
	`);

	if (
		!db
			.prepare(
				"SELECT 1 FROM pragma_table_info('room_posts') WHERE name = 'role'",
			)
			.get()
	)
		db.exec('ALTER TABLE room_posts ADD COLUMN role TEXT');

	if (
		!db
			.prepare(
				"SELECT 1 FROM pragma_table_info('room_deliveries') WHERE name = 'claim_pid'",
			)
			.get()
	)
		db.exec(
			'ALTER TABLE room_deliveries ADD COLUMN claim_pid INTEGER',
		);
}

// Keep the text fallback in room_posts. Only the room renderer loads the
// snapshots; notifications, plans and model history do not need pixel data.
function encode_parts(
	parts: ReplyParts,
	mask: (text: string) => string,
) {
	const saved = parts.map((part) => {
		if (part.type === 'markdown')
			return { type: part.type, content: mask(part.content) };
		const { type, name, template, data, error } = part;

		return {
			type,
			name: mask(name),
			template: mask(template),
			data,
			error: error && mask(error),
		};
	});

	return mask(JSON.stringify(saved));
}

const reply_parts = v.array(
	v.variant('type', [
		v.object({ type: v.literal('markdown'), content: v.string() }),
		v.object({
			type: v.literal('view'),
			name: v.string(),
			template: v.string(),
			data: v.unknown(),
			error: v.optional(v.string()),
		}),
	]),
);

// JSON.parse already guarantees that a view's data is JSON.
function is_reply_parts(value: ExtensionJson): value is ReplyParts {
	return v.is(reply_parts, value);
}

function decode_parts(json: string): ReplyParts | undefined {
	try {
		const parts: ExtensionJson = JSON.parse(json);

		if (is_reply_parts(parts)) return parts;
	} catch {
		// Fall back to the saved text if the snapshot cannot be read.
	}
}

type PostRow = Omit<
	RoomPost,
	'reply_to' | 'metadata' | 'parts' | 'role'
> & {
	role: RoomPost['role'] | null;
	parts_json?: string | null;
	reply_to: string | null;
	plan_json: string | null;
};

function read_post(row: Record<string, SQLOutputValue>): RoomPost {
	// SAFETY: every caller selects all room_posts columns, optionally joining parts_json.
	const { reply_to, plan_json, parts_json, role, ...post } =
		row as PostRow;

	// Before roles, typed replies targeted a member. Passive tool replies targeted all.
	const origin =
		role ??
		(reply_to && !plan_json && post.target === everyone
			? 'assistant'
			: undefined);

	const parts = parts_json && decode_parts(parts_json);

	return {
		...post,
		...(origin && { role: origin }),
		...(parts && { parts }),
		...(reply_to && { reply_to }),
		...(plan_json && { metadata: JSON.parse(plan_json) }),
	};
}

export function insert_post(
	sql: SQLTagStore,
	post: ChannelPost,
	mask: (text: string) => string,
) {
	const {
		id,
		room,
		sender,
		author,
		target,
		time,
		reply_to,
		metadata,
	} = post;

	const plan =
		metadata === undefined ? null : JSON.stringify(metadata);

	const row = sql.get`INSERT INTO room_posts
		(id, room, sender, author, target, text, time, reply_to, plan_json, role)
		VALUES (${id}, ${room}, ${sender}, ${author}, ${target},
			${mask(post.text)}, ${time}, ${reply_to ?? null}, ${plan}, ${post.role ?? null}) RETURNING *`!;

	return read_post(row);
}

function post_writer(
	sql: SQLTagStore,
	mask: (text: string) => string,
): RoomStore['post'] {
	const member = (room: string, id: string) =>
		sql.get`SELECT alias FROM room_members WHERE room = ${room} AND id = ${id}`;

	return (room, sender, address, text, recipients, options = {}) =>
		write(sql.db, () => {
			const { reply_to, online, update } = options;
			const author = member(room, sender)?.alias;

			if (!author) throw new Error('Sender is not in this room.');

			if (
				reply_to !== undefined &&
				!sql.get`SELECT 1 FROM room_posts WHERE room = ${room} AND id = ${reply_to}`
			)
				throw new Error('Reply must be to a post in this room.');

			if (update) {
				const latest = sql.get`SELECT id FROM room_posts
					WHERE room = ${room} AND plan_json IS NOT NULL ORDER BY rowid DESC LIMIT 1`;

				if (latest?.id !== update.base)
					throw new Error(
						'The shared data changed. Reopen it before editing.',
					);
			}

			const target = address.replace(/^@/, '');
			const direct = !update && target !== everyone;
			const ids = new Set(recipients);

			if (direct && ids.size !== 1)
				throw new Error(`Expected one recipient for @${target}.`);

			for (const id of ids) {
				const recipient = member(room, id);

				if (!recipient || (direct && recipient.alias !== target))
					throw new Error(
						'Room membership changed. Check the recipients.',
					);
			}

			const row = insert_post(
				sql,
				{
					id: crypto.randomUUID(),
					room,
					sender,
					// SAFETY: member selects the non-null TEXT alias of the sender.
					author: author as string,
					role: options.role,
					target,
					text,
					time: Date.now(),
					reply_to,
					metadata: update?.change,
				},
				mask,
			);

			if (options.parts?.length) {
				const json = encode_parts(options.parts, mask);
				sql.run`INSERT INTO room_post_parts (post, parts_json) VALUES (${row.id}, ${json})`;
			}

			for (const id of ids) {
				const state = online?.has(id) ? 'claimed' : 'pending';
				sql.run`INSERT INTO room_deliveries (post, recipient, state, claim_pid)
					VALUES (${row.id}, ${id}, ${state}, ${state === 'claimed' ? process.pid : null})`;
			}

			if (options.read_along) queue_listeners(sql, row);

			return row;
		});
}

// A reload can leave a live queue holding a receipt. Only a missing process
// proves that its claim is abandoned. Older package rows have no owner PID.
function abandoned(pid: number | null) {
	if (pid === null) return true;

	try {
		process.kill(pid, 0);

		return false;
	} catch (error) {
		return (
			error instanceof Error &&
			'code' in error &&
			error.code === 'ESRCH'
		);
	}
}

type Posts = Pick<
	RoomStore,
	| 'post'
	| 'history'
	| 'lookup'
	| 'outcomes'
	| 'room_outcomes'
	| 'recover'
	| 'pending'
	| 'claim'
	| 'settle'
>;

export function open_posts(
	sql: SQLTagStore,
	mask: (text: string) => string,
	reopen: () => DatabaseSync,
): Posts {
	// SQLite keeps the originating session for peer verification. In the room,
	// the same human writes through any of their sessions.
	const people = new Map<string, { id: string; alias: string }>();

	function attributed(post: RoomPost): RoomPost {
		if (post.role !== 'user') return post;
		let person = people.get(post.room);

		if (!person) {
			const row = sql.get`SELECT id, alias FROM room_members WHERE room = ${post.room} AND kind = 'human'`;

			if (!row) return post;
			person = { id: String(row.id), alias: String(row.alias) };
			people.set(post.room, person);
		}

		return {
			...post,
			via: post.sender,
			sender: person.id,
			author: person.alias,
		};
	}

	const read = (row: Record<string, SQLOutputValue>) =>
		attributed(read_post(row));

	const publish = post_writer(sql, mask);

	return {
		post: (...args) => attributed(publish(...args)),
		history(room, options) {
			if (options?.structured)
				return sql.all`SELECT p.*, r.parts_json FROM room_posts p
					LEFT JOIN room_post_parts r ON r.post = p.id
					WHERE p.room = ${room} ORDER BY p.rowid`.map(read);

			return sql.all`SELECT * FROM room_posts WHERE room = ${room} ORDER BY rowid`.map(
				read,
			);
		},
		lookup(session, post) {
			const row = sql.get`SELECT p.* FROM room_posts p
				JOIN room_members m ON p.room = m.room
				WHERE m.id = ${session} AND p.id = ${post}`;

			return row && read(row);
		},
		outcomes(post) {
			// SAFETY: room_deliveries stores a recipient ID and a ChannelOutcome state.
			return sql.all`SELECT recipient, state FROM room_deliveries
				WHERE post = ${post} ORDER BY rowid` as ChannelOutcome[];
		},
		room_outcomes(room) {
			// SAFETY: the join adds the non-null post ID to each delivery outcome.
			const rows =
				sql.all`SELECT d.post, d.recipient, d.state FROM room_deliveries d
				JOIN room_posts p ON p.id = d.post
				WHERE p.room = ${room} ORDER BY d.rowid` as (ChannelOutcome & {
					post: string;
				})[];

			return Map.groupBy(rows, (row) => row.post);
		},
		recover(recipient) {
			const owners = sql.all`SELECT DISTINCT claim_pid FROM room_deliveries
				WHERE recipient = ${recipient} AND state = 'claimed'
				AND legacy_claim = 0 AND claim_pid IS NOT ${process.pid}`;

			for (const { claim_pid } of owners) {
				// SAFETY: claim_pid is a nullable INTEGER read in SQLite default number mode.
				if (!abandoned(claim_pid as number | null)) continue;
				// Another connection may already have reclaimed or settled these rows.
				sql.run`UPDATE room_deliveries SET state = 'pending', claim_pid = NULL
					WHERE recipient = ${recipient} AND state = 'claimed'
					AND legacy_claim = 0 AND claim_pid IS ${claim_pid}`;
			}
		},
		pending(recipient) {
			return sql.all`SELECT p.* FROM room_deliveries d
				JOIN room_posts p ON d.post = p.id
				WHERE d.recipient = ${recipient} AND d.state = 'pending'
				ORDER BY p.rowid`.map(read);
		},
		claim(recipient, post) {
			const result = sql.run`UPDATE room_deliveries SET state = 'claimed', claim_pid = ${process.pid}
				WHERE recipient = ${recipient} AND post = ${post} AND state = 'pending'`;

			return result.changes === 1;
		},
		settle(recipient, post, outcome) {
			// A local queue can confirm consumption after /reload closed our connection.
			using late = sql.db.isOpen ? undefined : reopen();
			const current = late?.createTagStore() ?? sql;
			current.run`UPDATE room_deliveries SET state = ${outcome}, claim_pid = NULL
				WHERE recipient = ${recipient} AND post = ${post} AND state = 'claimed'
				AND legacy_claim = 0 AND claim_pid = ${process.pid}`;
		},
	};
}
