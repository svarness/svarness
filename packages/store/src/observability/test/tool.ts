import type { ReplyEvent, RequestRecord } from '@svarness/domain';
import { request_record } from '@svarness/domain/testing';
import type { Database } from '../../db.ts';

export const test_session = { workspace: '/w', session_id: 's1' };

export type Row = Record<string, string | number | null>;

export const rows = (
	db: Database,
	sql = 'SELECT * FROM events ORDER BY id',
) => db.prepare<Row, []>(sql).all();

export const request_event = (
	started_at: number,
	ended_at: number,
	extra: Partial<RequestRecord> = {},
) => ({
	type: 'request' as const,
	...request_record({
		provider: 'p',
		model: 'm',
		stop_reason: 'stop',
		started_at,
		ended_at,
		...extra,
	}),
});

export const tool_start = (
	call_id: string,
	name: string,
): ReplyEvent => ({
	type: 'tool_start',
	call_id,
	name,
});

export const tool_end = (
	extra: Partial<Extract<ReplyEvent, { type: 'tool_end' }>> = {},
): ReplyEvent => ({
	type: 'tool_end',
	call_id: 'c1',
	name: 'read',
	started_at: 1000,
	ended_at: 1250,
	is_error: false,
	result_bytes: 2,
	detail: { arguments: '{"path":"a.ts"}', output: 'ok' },
	...extra,
});

export const tool = (
	name: string,
	ended_at: number,
	duration: number,
	error?: string,
	label?: string,
	exit_code?: number,
): ReplyEvent =>
	tool_end({
		call_id: `${name}-${ended_at}`,
		name,
		started_at: ended_at - duration,
		ended_at,
		is_error: !!error,
		result_bytes: 1,
		detail: {
			arguments: '{}',
			output: error ?? 'ok',
			label,
			exit_code,
		},
	});
