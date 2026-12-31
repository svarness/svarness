import type { Conversation } from '@svarness/core';
import type {
	ObservabilityReports,
	ObservabilitySession,
	SessionTrace,
} from '@svarness/domain';
import { redaction_snapshot } from '@svarness/store';
import type { AppServices } from '../services.ts';
import type { SessionStores } from '../session/services.svelte.ts';
import { dashboard_context } from './context.ts';
import { local_server, type LocalServer } from './local-server.ts';
import { dashboard_response, dashboard_trace } from './response.ts';

function named_reports(
	log: NonNullable<SessionStores['observability']>,
	history: SessionStores['history'],
): ObservabilityReports {
	function named(rows: ObservabilitySession[]) {
		const mask = redaction_snapshot(log.redact);

		const names = history.names(
			rows.map((row) => [row.workspace, row.session_id]),
		);

		return rows.map((row, i) => {
			const title = names.get(i);

			return title ? { ...row, title: mask(title) } : row;
		});
	}

	return {
		overview(range) {
			const report = log.overview(range);

			return {
				...report,
				recent_sessions: named(report.recent_sessions),
			};
		},
		tools: log.tools.bind(log),
		sessions(range, filter) {
			const needle = filter?.search?.trim().toLowerCase();

			const report = log.sessions(range, {
				workspace: filter?.workspace,
				limit: needle ? undefined : filter?.limit,
			});

			const rows = named(report.sessions);

			if (!needle) return { ...report, sessions: rows };

			const sessions = rows.filter((row) =>
				[row.title, row.session_id, row.workspace, row.model].some(
					(value) => value?.toLowerCase().includes(needle),
				),
			);

			return {
				...report,
				sessions: sessions.slice(0, filter?.limit),
			};
		},
	};
}

function dashboard_readers(
	chat: Conversation,
	services: AppServices,
	stores: SessionStores,
) {
	const log = stores.observability;
	const current = () => services.current_session();

	return {
		current,
		name: () => services.session_name?.() ?? '',
		revision: () => log.revision(),
		observability: named_reports(log, stores.history),
		trace: (session?: string) =>
			dashboard_trace(stores, session ?? current()),
		trace_span: (session: string | undefined, id: number) =>
			dashboard_response(
				stores,
				session ?? current(),
				id,
				!session || session === current() ? chat : undefined,
			),
		event: (session: string, id: number) => log.event(session, id),
		search_events: (session: string, query: string) =>
			log.search_events(session, query),
		info: (session: string, trace?: SessionTrace) =>
			dashboard_context(
				chat,
				stores,
				services.workspace,
				current(),
				session,
				trace,
			),
		context: () => services.context_breakdown?.(),
	};
}

export function bind_dashboard(
	chat: Conversation,
	services: AppServices,
	stores: SessionStores,
	launch: (
		readers: ReturnType<typeof dashboard_readers>,
	) => Promise<LocalServer>,
) {
	const dashboard = local_server(async () =>
		launch(dashboard_readers(chat, services, stores)),
	);

	services.dashboard = () => dashboard.open();
	services.dashboard_url = dashboard.url;

	return () => dashboard.stop();
}
