import type {
	ReplyEvent,
	RequestRecord,
	SideKind,
	TraceRawEvent,
	TraceUsage,
} from '@svarness/domain';
import {
	clip,
	max_error_chars,
	redaction_snapshot,
	stored_payload,
	type Redact,
} from './payload.ts';

export type EventSummary = TraceUsage & {
	ts: number;
	type: TraceRawEvent['type'];
	provider: string | null;
	model: string | null;
	call_id: string | null;
	tool_name: string | null;
	is_error: 0 | 1 | null;
	error_text: string | null;
	exit_code: number | null;
	duration_ms: number | null;
};

export type EventColumns = EventSummary & {
	payload_json: string;
	truncated: 0 | 1;
};

export type StoredEventColumns = Omit<EventColumns, 'type'> & {
	type: EventColumns['type'] | 'side_request';
};

export const no_request = {
	provider: null,
	model: null,
	input_tokens: null,
	output_tokens: null,
	cache_read_tokens: null,
	cache_write_tokens: null,
	cost_usd: null,
};

export const no_values: Omit<
	EventColumns,
	'ts' | 'type' | 'payload_json'
> = {
	...no_request,
	truncated: 0,
	call_id: null,
	tool_name: null,
	is_error: null,
	error_text: null,
	exit_code: null,
	duration_ms: null,
};

export function side_request_columns(
	kind: SideKind,
	request: RequestRecord,
	mask: Redact,
): StoredEventColumns {
	const redact = redaction_snapshot(mask);
	const provider = request.provider ? redact(request.provider) : null;
	const model = request.model ? redact(request.model) : null;

	const error = request.error
		? clip(redact(request.error), max_error_chars)
		: null;

	return {
		...no_values,
		ts: request.ended_at,
		type: 'side_request',
		provider,
		model,
		tool_name: kind,
		payload_json: JSON.stringify({
			kind,
			...(request.stop_reason !== undefined && {
				stop_reason: request.stop_reason,
			}),
		}),
		is_error: request.error ? 1 : 0,
		error_text: error,
		duration_ms: Math.max(0, request.ended_at - request.started_at),
		input_tokens: request.input_tokens,
		output_tokens: request.output_tokens,
		cache_read_tokens: request.cache_read_tokens,
		cache_write_tokens: request.cache_write_tokens,
		cost_usd: request.cost_usd,
	};
}

export function event_columns(
	event: ReplyEvent,
	mask: Redact,
	clock: () => number,
): EventColumns | undefined {
	const now = clock();

	if (event.type === 'tool_start') {
		const payload = stored_payload(
			{ name: event.name, parent_call_id: event.parent_call_id },
			undefined,
			undefined,
			mask,
		);

		return {
			...no_values,
			ts: now,
			type: 'tool_start',
			payload_json: payload.json,
			call_id: event.call_id,
			tool_name: event.name,
		};
	}

	if (event.type === 'tool_end') {
		const { type: _, detail, ...record } = event;
		const redact = detail ? redaction_snapshot(mask) : mask;

		const payload = stored_payload(
			detail?.label
				? { label: redact(detail.label), ...record }
				: record,
			detail?.arguments,
			detail?.output,
			redact,
		);

		return {
			...no_values,
			ts: record.ended_at,
			type: 'tool_end',
			payload_json: payload.json,
			truncated: payload.truncated ? 1 : 0,
			call_id: record.call_id,
			tool_name: record.name,
			is_error: record.is_error ? 1 : 0,
			error_text:
				record.is_error && detail
					? clip(redact(detail.output), max_error_chars)
					: null,
			exit_code: detail?.exit_code ?? null,
			duration_ms: record.ended_at - record.started_at,
		};
	}

	if (event.type !== 'request') return;
	const redact = redaction_snapshot(mask);
	const { type: _, ...record } = event;
	const provider = record.provider && redact(record.provider);
	const model = record.model && redact(record.model);

	const error =
		record.error && clip(redact(record.error), max_error_chars);

	const response_model =
		record.response_model &&
		redact(record.response_model).slice(0, 500);

	const payload = stored_payload(
		{ ...record, provider, model, response_model, error },
		undefined,
		undefined,
		redact,
	);

	return {
		...no_values,
		ts: record.ended_at,
		type: 'request',
		provider: provider ?? null,
		model: model ?? null,
		payload_json: payload.json,
		is_error: record.error ? 1 : 0,
		error_text: error ?? null,
		duration_ms: record.ended_at - record.started_at,
		input_tokens: record.input_tokens,
		output_tokens: record.output_tokens,
		cache_read_tokens: record.cache_read_tokens,
		cache_write_tokens: record.cache_write_tokens,
		cost_usd: record.cost_usd,
	};
}
