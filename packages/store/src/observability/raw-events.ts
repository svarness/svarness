import type { JsonValue, TraceRawEvent } from '@svarness/domain';
import * as v from 'valibot';
import type { Database } from '../db.ts';
import { parse_stored, type Redact } from './payload.ts';

type RawRow = Pick<
	TraceRawEvent,
	| 'id'
	| 'ts'
	| 'type'
	| 'turn_id'
	| 'turn_ordinal'
	| 'sequence'
	| 'call_id'
> & {
	is_error: number | null;
	payload_json: string;
	truncated: number;
};

function object_payload(
	value: JsonValue,
): value is Record<string, JsonValue> {
	return v.is(v.object({}), value);
}

export function raw_event(
	row: RawRow,
	redact: Redact,
): TraceRawEvent {
	const payload = parse_stored(row.payload_json) ?? null;

	if (object_payload(payload)) {
		for (const [key, value] of Object.entries(payload)) {
			if (
				typeof value === 'string' &&
				key !== 'output' &&
				key !== 'arguments'
			)
				payload[key] = redact(value);
		}
	}

	return {
		id: row.id,
		ts: row.ts,
		type: row.type,
		turn_id: row.turn_id,
		turn_ordinal: row.turn_ordinal,
		sequence: row.sequence,
		call_id: row.call_id && redact(row.call_id),
		failed: row.is_error === 1,
		truncated: row.truncated === 1,
		payload,
	};
}

function at_path(value: JsonValue, path: string) {
	for (const key of path.split('.')) {
		if (Array.isArray(value)) {
			if (!/^\d+$/.test(key)) return undefined;
			value = value[Number(key)];
		} else {
			if (!object_payload(value) || !Object.hasOwn(value, key))
				return undefined;
			value = value[key];
		}
	}

	return value;
}

function matches(part: string) {
	const needle = part.toLowerCase();

	if (needle.startsWith('json:')) {
		const [path, ...rest] = part.slice(5).split('=');
		const expected = rest.join('=').toLowerCase();

		return (event: TraceRawEvent) => {
			const found = at_path(event.payload, path);

			return (
				found !== undefined &&
				JSON.stringify(found).toLowerCase().includes(expected)
			);
		};
	}

	if (needle.startsWith('type:'))
		return (event: TraceRawEvent) =>
			event.type.includes(needle.slice(5));

	if (needle.startsWith('tool:'))
		return (event: TraceRawEvent) => {
			const tool = at_path(event.payload, 'name');

			return (
				typeof tool === 'string' &&
				tool.toLowerCase().includes(needle.slice(5))
			);
		};

	return (_event: TraceRawEvent, text: string) =>
		text.includes(needle);
}

export function search_events(
	db: Database,
	session: string,
	query: string,
	limit: number,
	redact: Redact,
) {
	const terms = query.trim().split(/\s+/).map(matches);

	const page =
		db.prepare<RawRow>(`SELECT id, ts, type, turn_id, turn_ordinal, sequence,
		call_id, is_error, payload_json, truncated FROM events
		WHERE session_id = ? AND type <> 'side_request' AND id < ? ORDER BY id DESC LIMIT ?`);

	const ids: number[] = [];
	let before = Number.MAX_SAFE_INTEGER;

	while (limit > 0) {
		const rows = page.all(session, before, Math.min(limit, 128));

		if (!rows.length) break;

		for (const row of rows) {
			const event = raw_event(row, redact);
			const text = JSON.stringify(event).toLowerCase();

			if (terms.every((test) => test(event, text))) ids.push(row.id);
		}

		limit -= rows.length;
		before = rows.at(-1)!.id;
	}

	return ids;
}
