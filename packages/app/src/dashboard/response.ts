import { transcript_text, type Conversation } from '@svarness/core';
import type { TraceSpanDetail } from '@svarness/domain';
import { matched_response, max_payload_chars } from '@svarness/store';
import type { SessionStores } from '../session/services.svelte.ts';

type DashboardStores = Pick<
	SessionStores,
	'transaction' | 'history' | 'observability'
>;

function children(
	stores: DashboardStores,
	workspace: string,
	session: string,
) {
	const agents = Map.groupBy(
		stores.history.agents(workspace, session),
		(agent) => agent.call,
	);

	return (call?: string | null) =>
		call ? (agents.get(call)?.map((agent) => agent.id) ?? []) : [];
}

export function dashboard_trace(
	stores: DashboardStores,
	session: string,
) {
	return stores.observability.trace(session, (workspace) =>
		children(stores, workspace, session),
	);
}

function live_text(chat: Conversation | undefined, ordinal: number) {
	if (!chat) return;
	const start = chat.turns[ordinal]?.at_message;

	if (start === undefined) return;
	const reply = chat.messages[start + 1];

	return reply?.role === 'assistant'
		? transcript_text(reply)
		: undefined;
}

function single_reply(
	stores: DashboardStores,
	turn: [string, string, number],
	span: TraceSpanDetail,
) {
	if (span.stop_reason !== 'stop') return false;
	const saved = stores.observability.only_request(...turn);

	return (
		saved &&
		saved.started_at === span.started_at &&
		saved.ended_at === span.ended_at &&
		saved.model === span.model &&
		saved.provider === span.provider
	);
}

export function dashboard_response(
	stores: DashboardStores,
	session: string,
	id: number,
	chat?: Conversation,
): TraceSpanDetail | undefined {
	const log = stores.observability;

	return stores.transaction(() => {
		const span = log.span(session, id);

		if (!span?.workspace) return span;

		if (span.kind === 'tool') {
			span.child_sessions = children(
				stores,
				span.workspace,
				session,
			)(span.call_id);

			return span;
		}

		if (span.kind !== 'request' || span.failed) return span;

		const turn: [string, string, number] = [
			span.workspace,
			session,
			span.turn_ordinal,
		];

		if (log.current_request_run(...turn) !== span.turn_id)
			return span;

		try {
			const saved = stores.history.assistant_text(...turn);
			const text = saved ?? live_text(chat, span.turn_ordinal);

			if (!text) return span;
			const masked = log.redact(text);

			const response =
				matched_response(span.events?.[0]?.payload, masked) ??
				(saved && single_reply(stores, turn, span)
					? masked
					: undefined);

			if (!response) return span;
			span.assistant_response = response.slice(0, max_payload_chars);

			if (response.length > max_payload_chars) span.truncated = true;
		} catch {
			return span;
		}

		return span;
	});
}
