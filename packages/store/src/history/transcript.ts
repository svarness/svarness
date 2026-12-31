import {
	max_output_chars,
	max_template_bytes,
	max_view_data_bytes,
	type ChangeStatus,
	type ChatMessage,
	type CommandRun,
	type FileChange,
	type ImageAttachment,
	type ViewRecord,
	type WidgetRecord,
} from '@svarness/domain';
import type { Database } from '../db.ts';
import type { open_titles, Title } from './titles.ts';

export type SaveTranscript = ReturnType<
	typeof open_transcript
>['save'];

type StoredMessage = ChatMessage & {
	parts_json: string | null;
	turn_id: number;
	turn_ordinal: number;
	ordinal: number;
};

function starts_turn(role: ChatMessage['role'], has_turn: boolean) {
	return !has_turn || role === 'user';
}

type StoredChange = {
	path: string;
	status: ChangeStatus;
	created: boolean;
	error?: string;
	before?: string;
	after?: string;
};

type StoredWidget = Omit<WidgetRecord, 'live'>;

type Parts = Pick<
	ChatMessage,
	| 'images'
	| 'marker_text'
	| 'reads'
	| 'check'
	| 'commands'
	| 'views'
	| 'thinking'
	| 'delivery'
	| 'compaction'
	| 'tool_context'
	| 'saved_request'
> & {
	changes?: StoredChange[];
	widgets?: StoredWidget[];
};

export const max_image_bytes = 1024 * 1024;

function stored_image({
	name,
	mime,
	data,
	bytes,
	omitted,
}: ImageAttachment) {
	const kept = !omitted && bytes <= max_image_bytes;

	return kept
		? { name, mime, data, bytes }
		: { name, mime, data: '', bytes, omitted: true };
}

function stored_view({ name, template, data, error }: ViewRecord) {
	const json = JSON.stringify(data ?? null);

	if (
		typeof template !== 'string' ||
		Buffer.byteLength(template) > max_template_bytes ||
		Buffer.byteLength(json) > max_view_data_bytes
	)
		return {
			name,
			template: '',
			data: null,
			error: 'View too large to keep.',
		};
	const view: ViewRecord = { name, template, data: JSON.parse(json) };

	if (error !== undefined) view.error = error;

	return view;
}

function displayed_message({ role, text }: ChatMessage): ChatMessage {
	if (
		(role !== 'assistant' && role !== 'user') ||
		typeof text !== 'string'
	) {
		throw new Error('Invalid transcript message');
	}

	return { role, text };
}

function stored_command(run: CommandRun): CommandRun {
	return { ...run, output: run.output.slice(-max_output_chars) };
}

export function stored_user_command(run: CommandRun): CommandRun {
	if (run.bang) return stored_command(run);
	const { command, status, exit_code, tool } = run;

	return { command, status, exit_code, tool, cwd: '', output: '' };
}

function parts_of({
	role,
	marker_text,
	reads,
	changes,
	check,
	widgets,
	views,
	images,
	thinking,
	commands,
	delivery,
	compaction,
	tool_context,
	saved_request,
}: ChatMessage) {
	const parts: Parts = {};

	if (role === 'user') {
		if (commands?.length)
			parts.commands = commands.map(stored_user_command);

		if (images?.length) parts.images = images.map(stored_image);

		if (compaction) parts.compaction = compaction;

		if (delivery) parts.delivery = delivery;

		return Object.keys(parts).length ? JSON.stringify(parts) : null;
	}

	if (marker_text !== undefined) parts.marker_text = marker_text;

	if (reads?.length) parts.reads = reads;

	if (tool_context) parts.tool_context = tool_context;

	if (saved_request) parts.saved_request = saved_request;

	if (thinking)
		parts.thinking = {
			text: thinking.text,
			blocks: thinking.blocks,
			started_at: thinking.started_at,
			...(thinking.ms !== undefined && { ms: thinking.ms }),
		};

	if (changes?.length)
		parts.changes = changes.map((c) => {
			const stored: StoredChange = {
				path: c.path,
				status: c.status,
				created: c.before === null,
			};

			if (c.error !== undefined) stored.error = c.error;

			if (!c.omitted) {
				stored.before = c.before ?? undefined;
				stored.after = c.after;
			}

			return stored;
		});

	if (check)
		parts.check = {
			command: check.command,
			exitCode: check.exitCode,
			output: check.output,
		};

	if (widgets?.length)
		parts.widgets = widgets.map((w) => ({
			id: w.id,
			source: w.source,
			args: w.args,
			value: w.value,
			updated_at: w.updated_at,
		}));

	if (views?.length) parts.views = views.map(stored_view);

	if (commands?.length) parts.commands = commands.map(stored_command);

	return Object.keys(parts).length ? JSON.stringify(parts) : null;
}

function stored_before(
	c: { before?: string | null; created?: boolean },
	kept: boolean,
) {
	if (kept) return c.before ?? null;

	return c.created ? null : '';
}

function restored_message(row: StoredMessage): ChatMessage {
	const message = displayed_message(row);

	if (!row.parts_json) return message;

	const { changes, widgets, ...parts }: Parts = JSON.parse(
		row.parts_json,
	);

	if (changes)
		message.changes = changes.map((c): FileChange => {
			const kept = c.after !== undefined;

			return {
				path: c.path,
				status: c.status,
				before: stored_before(c, kept),
				after: kept ? c.after! : '',
				...(c.error !== undefined && { error: c.error }),
				...(!kept && { omitted: true }),
			};
		});

	if (widgets)
		message.widgets = widgets.map((w) => ({ ...w, live: false }));

	return { ...parts, ...message };
}

function common_prefix(
	previous: StoredMessage[],
	transcript: ChatMessage[],
) {
	let i = 0;

	while (
		i < previous.length &&
		i < transcript.length &&
		previous[i].role === transcript[i].role &&
		previous[i].text === transcript[i].text &&
		previous[i].parts_json === parts_of(transcript[i])
	)
		i++;

	return i;
}

export function open_transcript(
	db: Database,
	titles: ReturnType<typeof open_titles>,
) {
	const exists = db.prepare(
		'SELECT 1 FROM sessions WHERE workspace = ? AND id = ?',
	);

	const rows = db.prepare<StoredMessage, [string, string]>(`
		SELECT t.id AS turn_id, t.ordinal AS turn_ordinal, m.ordinal, m.role, m.text, m.parts_json
		FROM turns t JOIN messages m ON m.turn_id = t.id
		WHERE t.workspace = ? AND t.session_id = ? ORDER BY t.ordinal, m.ordinal`);

	const trim_turns = db.prepare(
		'DELETE FROM turns WHERE workspace = ? AND session_id = ? AND ordinal > ?',
	);

	const trim_messages = db.prepare(
		'DELETE FROM messages WHERE turn_id = ? AND ordinal > ?',
	);

	const new_turn = db.prepare(
		'INSERT INTO turns (workspace, session_id, ordinal) VALUES (?, ?, ?)',
	);

	const new_message = db.prepare(
		'INSERT INTO messages (turn_id, ordinal, role, text, parts_json) VALUES (?, ?, ?, ?, ?)',
	);

	const persist = db.transaction(
		(
			workspace: string,
			id: string,
			title: Title,
			transcript: ChatMessage[],
		) => {
			titles.put(workspace, id, title, Date.now());
			const previous = rows.all(workspace, id);
			let i = common_prefix(previous, transcript);
			const last = previous[i - 1];
			let turn = last?.turn_id;
			let turn_ordinal = last?.turn_ordinal ?? -1;
			let ordinal = last?.ordinal ?? -1;

			if (i < previous.length) {
				trim_turns.run(workspace, id, turn_ordinal);

				if (last) trim_messages.run(last.turn_id, ordinal);
			}

			for (; i < transcript.length; i++) {
				const { role, text } = transcript[i];
				const parts = parts_of(transcript[i]);

				if (starts_turn(role, turn !== undefined)) {
					turn = new_turn.run(workspace, id, ++turn_ordinal).rowid;
					ordinal = -1;
				}

				new_message.run(turn, ++ordinal, role, text, parts);
			}
		},
	);

	return {
		save: (
			workspace: string,
			id: string,
			messages: readonly ChatMessage[],
		) => {
			if (!messages.length) {
				trim_turns.run(workspace, id, -1);

				return;
			}

			const transcript = messages.map((m) => ({
				...m,
				...displayed_message(m),
			}));

			persist(
				workspace,
				id,
				titles.for_save(workspace, id, transcript),
				transcript,
			);
		},
		load: (workspace: string, id: string) => {
			const found = rows.all(workspace, id);

			if (found.length || exists.get(workspace, id))
				return found.map(restored_message);

			return undefined;
		},
	};
}
