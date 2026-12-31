import type { ChatMessage, RecallHit } from '@svarness/domain';
import { prompt_texts } from '@svarness/domain';
import type { Database } from '../db.ts';

export type SessionSummary = {
	id: string;
	title: string;
	updated: number;
	parent_id: string | null;
	parent_turn: number | null;
};

export function match_expression(query: string) {
	const words = query.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

	return words.map((w) => `"${w}"*`).join(' AND ') || '""';
}

const per_session = 2;
const excerpt_words = 24;

function prompt_reader(db: Database) {
	const first_prompt = db.prepare<
		{ text: string },
		[string, string]
	>(`
		SELECT m.text FROM turns t JOIN messages m ON m.turn_id = t.id
		WHERE t.workspace = ? AND t.session_id = ? AND m.role = 'user'
		ORDER BY t.ordinal, m.ordinal LIMIT 1`);

	const compacted = db.prepare<
		{ tokens_after: number; created_at: number },
		[string, string]
	>(`
		SELECT json_extract(m.parts_json, '$.compaction.tokens_after') AS tokens_after,
			json_extract(m.parts_json, '$.compaction.created_at') AS created_at
		FROM turns t JOIN messages m ON m.turn_id = t.id
		WHERE t.workspace = ? AND t.session_id = ? AND m.role = 'user'
			AND m.parts_json IS NOT NULL AND created_at IS NOT NULL
		ORDER BY t.ordinal DESC, m.ordinal DESC LIMIT 1`);

	const prompts = db.prepare<
		{ text: string; delivery: string | null },
		[string, string, number, number]
	>(`SELECT m.text, json_extract(m.parts_json, '$.delivery') AS delivery FROM messages m
		JOIN turns t ON t.id = m.turn_id
		JOIN sessions s ON s.workspace = t.workspace AND s.id = t.session_id
		WHERE t.workspace = ? AND t.session_id <> ? AND m.role = 'user'
			AND s.agent_of IS NULL
		ORDER BY s.updated DESC, s.rowid DESC, t.ordinal DESC, m.ordinal DESC
		LIMIT ? OFFSET ?`);

	return {
		prompt_context: (workspace: string, id: string) => ({
			prompt: first_prompt.get(workspace, id)?.text,
			compaction: compacted.get(workspace, id) ?? undefined,
		}),
		user_prompts: (
			workspace: string,
			except_session: string,
			limit = 200,
		) => {
			const entries: string[] = [];

			// Mail must not use up the workspace prompt limit.
			for (let offset = 0; entries.length < limit; offset += limit) {
				const rows = prompts.all(
					workspace,
					except_session,
					limit,
					offset,
				);

				for (const row of rows) {
					const delivery: ChatMessage['delivery'] = row.delivery
						? JSON.parse(row.delivery)
						: undefined;

					entries.push(...prompt_texts(row.text, delivery).reverse());
				}

				if (rows.length < limit) break;
			}

			return entries.slice(0, limit).reverse();
		},
	};
}

export function open_search(db: Database) {
	const find = db.prepare<
		Omit<RecallHit, 'agent'> & { agent: string | null },
		[string, string, string, number]
	>(`SELECT s.id AS session_id, s.title, s.updated, t.ordinal AS turn, m.role,
			s.agent_name AS agent,
			snippet(message_fts, 0, '«', '»', '…', ${excerpt_words}) AS excerpt
		FROM message_fts
		JOIN messages m ON m.id = message_fts.rowid
		JOIN turns t ON t.id = m.turn_id
		JOIN sessions s ON s.workspace = t.workspace AND s.id = t.session_id
		WHERE t.workspace = ? AND t.session_id <> ? AND message_fts MATCH ?
		ORDER BY rank LIMIT ?`);

	const latest = db.prepare<
		SessionSummary,
		[string]
	>(`SELECT id, title, updated, parent_id, parent_turn
		FROM sessions WHERE workspace = ? AND agent_of IS NULL
		ORDER BY updated DESC, rowid DESC LIMIT 100`);

	const titled = db.prepare<
		SessionSummary,
		[string, string, string, string]
	>(`
		SELECT id, title, updated, parent_id, parent_turn FROM sessions
		WHERE workspace = ? AND agent_of IS NULL AND (
			instr(lower(title), lower(?)) > 0 OR id IN (
				SELECT t.session_id FROM message_fts
				JOIN messages m ON m.id = message_fts.rowid
				JOIN turns t ON t.id = m.turn_id
				WHERE t.workspace = ? AND message_fts MATCH ?
			)
		) ORDER BY updated DESC, rowid DESC LIMIT 100`);

	return {
		list: (workspace: string, query = ''): SessionSummary[] => {
			const needle = query.trim();

			if (!needle) return latest.all(workspace);

			return titled.all(
				workspace,
				needle,
				workspace,
				match_expression(needle),
			);
		},
		...prompt_reader(db),
		assistant_text: (
			workspace: string,
			session: string,
			turn: number,
		) => {
			const rows = db
				.prepare<{ text: string }>(`
				SELECT m.text FROM turns t JOIN messages m ON m.turn_id = t.id
				WHERE t.workspace = ? AND t.session_id = ? AND t.ordinal = ?
				AND m.role = 'assistant' LIMIT 2`)
				.all(workspace, session, turn);

			return rows.length === 1 ? rows[0].text : undefined;
		},
		search_messages: (
			workspace: string,
			except_session: string,
			query: string,
			limit: number,
		): RecallHit[] => {
			if (!/[\p{L}\p{M}\p{N}]/u.test(query) || limit < 1) return [];
			const seen = new Map<string, number>();

			return find
				.all(
					workspace,
					except_session,
					match_expression(query),
					limit * 5,
				)
				.map(({ agent, ...hit }): RecallHit => ({
					...hit,
					...(agent !== null && { agent }),
				}))
				.filter((hit) => {
					const n = (seen.get(hit.session_id) ?? 0) + 1;
					seen.set(hit.session_id, n);

					return n <= per_session;
				})
				.slice(0, limit);
		},
	};
}
