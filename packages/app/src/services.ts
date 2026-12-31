import type { SavedConversation } from '@svarness/domain/harness-api';
import type { CodemodeMeasures } from '@svarness/local';
import type { ModelAccess } from '@svarness/model';
import type {
	ObservabilityStore,
	SessionSummary,
	TitleSource,
	UsageReport,
} from '@svarness/store';
import type { composer_library } from './composer/library.ts';
import type { StorageServices } from './storage.ts';
import type { ProjectTrust } from './trust.ts';

export type ModelServices = Pick<
	ModelAccess,
	| 'auth_path'
	| 'auth_error'
	| 'providers'
	| 'provider_name'
	| 'models'
	| 'classifiers'
	| 'model'
	| 'configured'
	| 'check_selection'
	| 'stored'
	| 'login'
	| 'logout'
>;

import type {
	AgentInfo,
	AgentStatus,
	ContextBreakdown,
	ExtraToolImage,
	FilePreview,
	ImageAttachment,
	SessionTrace,
	TraceSpanDetail,
	UsageDetail,
	UsageScope,
} from '@svarness/domain';

export type ExtensionNotice = { id: string; text: string };

export type AppServices = {
	workspace: string;
	library?: ReturnType<typeof composer_library>;
	list_sessions(query?: string): readonly SessionSummary[];
	current_session(): string;
	session_signal?(): AbortSignal;
	session_name?(): string;
	save_error?(): string | undefined;
	flush_session?(): void;
	extension_notices?(): readonly ExtensionNotice[];
	record_delivery?: ObservabilityStore['record_delivery'];
	session_title(): { title: string; source: TitleSource } | undefined;
	rename_session(title: string): string;
	branch_session(
		turn_index: number | null,
		name?: string,
	): {
		draft: string;
		images: ImageAttachment[];
	};
	resume_session(id: string): void;
	agent_parent?(): string | undefined;
	saved_agent_name?(): string | undefined;
	ended_agents?(): readonly SavedConversation[];
	agent_archive?: {
		list(
			parent: string,
		): { id: string; name: string; status: AgentStatus | 'ended' }[];
	};
	new_session(): void;
	list_files(
		directory: string,
		signal?: AbortSignal,
	): Promise<{ entries: string[]; omitted: boolean }>;
	agent_info?(): AgentInfo;
	trust?: ProjectTrust;
	context_breakdown?(): ContextBreakdown | undefined;
	read_file(path: string, signal?: AbortSignal): Promise<FilePreview>;
	read_image_preview(
		path: string,
		signal?: AbortSignal,
	): Promise<ExtraToolImage | undefined>;
	dashboard?(): Promise<string>;
	dashboard_url?(): string | undefined;
	open_url(url: string): Promise<boolean>;
	usage(scope: UsageScope, detail?: UsageDetail): UsageReport;
	storage?: StorageServices;
	/** Codemode totals for the current session, once it has run a script. */
	codemode_measures?(): CodemodeMeasures | undefined;
	observability?: Pick<ObservabilityStore, 'summary' | 'tools'>;
	trace?(): SessionTrace;
	trace_span?(id: number): TraceSpanDetail | undefined;
};
