import type { FileChange } from './change-report.ts';
import type {
	CommandOutcome,
	CommandRequest,
	CommandRun,
	ShellTaskRequest,
} from './command/contracts.ts';
import type { CommandReport } from './command/report.ts';
import type {
	Compaction,
	CompactionPlan,
	CompactionPlanInput,
	SummarizeInput,
} from './compaction.ts';
import type { ContextBreakdown } from './context-meter.ts';
import type {
	ExtraTool,
	JsonObject,
	ToolOutcome,
} from './extra-tools.ts';
import type { ExtensionAttachment } from './harness-api/index.ts';
import type {
	ExtensionSession,
	MessageDisplay,
} from './harness-api/session.ts';
import type { ViewRecord } from './harness-api/view.ts';
import type { ImageAttachment } from './image.ts';
import type { RequestUsage } from './usage.ts';
import type {
	ScriptMetrics,
	TraceSubcall,
} from './workspace-contracts.ts';

export type { ChangeStatus, FileChange } from './change-report.ts';

export type { ViewRecord } from './harness-api/view.ts';

export type { ImageAttachment } from './image.ts';

export type ConversationPhase =
	| 'idle'
	| 'replying'
	| 'shell'
	| 'checking'
	| 'reverting'
	| 'compacting';

export type ReplyEnd = {
	readonly status: 'completed' | 'failed' | 'stopped';
	readonly queued: number;
	readonly elapsed_ms: number;
	readonly changed_files: number;
	readonly text: string;
};

export type ToolContext = {
	messages: unknown[];
	text_end: number;
	marker_text?: string;
};

export type CheckResult = {
	command: string;
	exitCode: number | null;
	output: string;
};

export type RequestRecord = RequestUsage & {
	provider?: string;
	model?: string;
	response_model?: string;
	started_at: number;
	ended_at: number;
	stop_reason?: string;
	error?: string;
	context_window?: number;
};

export type ToolRecord = {
	call_id: string;
	name: string;
	started_at: number;
	ended_at: number;
	is_error: boolean;
	result_bytes: number;
	/** Numbers from a script run, on the run's own tool record. */
	metrics?: ScriptMetrics;
};

export type ToolDisplay = Pick<ExtraTool, 'label' | 'expandable'> &
	Pick<CommandRun, 'exit_code'>;

export type ToolDetail = ToolDisplay & {
	arguments: string;
	script?: string;
	output: string;
};

export type Telemetry = {
	requests: RequestRecord[];
	tools: ToolRecord[];
};

export type WidgetStatus = 'ok' | 'error' | 'running';

export type WidgetValue = {
	text: string;
	data?: unknown;
	status: WidgetStatus;
};

export type WidgetArgSpec = {
	type: 'string';
	required?: boolean;
	description: string;
};

export type WidgetSource = {
	name: string;
	description: string;
	args: Record<string, WidgetArgSpec>;
	start(
		args: Record<string, string>,
		emit: (value: WidgetValue) => void,
		signal: AbortSignal,
	): void | Promise<void>;
};

export type WidgetSourceInfo = Pick<
	WidgetSource,
	'name' | 'description' | 'args'
>;

export type WidgetRecord = {
	id: number;
	source: string;
	args: Record<string, string>;
	value: WidgetValue;
	updated_at: number;
	live?: boolean;
	pinned?: boolean;
};

export type PinnedWidget = {
	source: string;
	args: Record<string, string>;
	reply_id?: number;
};

export const thinking_values = [
	'off',
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
	'max',
] as const;

type ThinkingTime = { started_at: number; ms?: number };

export type Thinking = ThinkingTime & {
	text: string;
	// Offsets into thinking text and raw reply text. Reads don't advance reply text.
	blocks?: (ThinkingTime & {
		start: number;
		at: number;
		reads: number;
	})[];
};

export type { MessageDisplay };

export type DeliverySource =
	| { display: MessageDisplay }
	| { prompt: boolean };

export type ReadActivity = { path: string; failed: boolean };

type ToolImageActivity = {
	path?: never;
	tool: string;
	result: number;
	failed: boolean;
};

export type ChatMessage = {
	role: 'user' | 'assistant';
	text: string;
	// History keeps the original activity positions when text contains plain notes.
	marker_text?: string;
	skill?: { name: string; prompt: string };
	images?: ImageAttachment[];
	delivery?: (DeliverySource & {
		length: number;
		commands: number;
	})[];
	changes?: FileChange[];
	check?: CheckResult;
	widgets?: WidgetRecord[];
	views?: ViewRecord[];
	commands?: CommandRun[];
	reads?: ((ReadActivity | ToolImageActivity) & { at: number })[];
	tool_context?: ToolContext;
	saved_request?: RequestRecord & { breakdown?: ContextBreakdown };
	thinking?: Thinking;
	telemetry?: Telemetry;
	compaction?: Compaction;
};

export type TextEdit = { old_text: string; new_text: string };

export type ChangeRequest =
	| { path: string; contents: string }
	| ({ path: string } & TextEdit)
	| { path: string; edits: readonly TextEdit[] };

export type ContextStore = {
	capture(input: { tool: string; summary: string; text: string }): {
		id: string;
		bytes: number;
		lines: number;
		chunks: number;
	};
	search(
		query: string,
		limit?: number,
	): {
		id: string;
		ordinal: number;
		title: string;
		snippet: string;
	}[];
	get(
		id: string,
		from?: number,
		to?: number,
	): { ordinal: number; title: string; content: string }[];
};

export type ReplyEvent =
	| { type: 'text'; delta: string }
	| { type: 'thinking'; delta: string }
	| { type: 'thinking_end' }
	| {
			type: 'tool_start';
			call_id: string;
			name: string;
			parent_call_id?: string;
	  }
	| { type: 'skill'; name: string }
	| ({ type: 'read' } & ReadActivity)
	| ({ type: 'tool_images' } & ToolImageActivity)
	| ({ type: 'tool_end' } & ToolRecord & { detail?: ToolDetail })
	| ({ type: 'request' } & RequestRecord);

export type TurnAttachment = {
	provider: string;
	model: string;
	part: ExtensionAttachment;
	model_text?: string;
};

/** Request-only content is never part of the stored transcript. */
export type RequestMessage = ChatMessage & {
	attachment?: TurnAttachment;
};

export type Classify = ExtensionSession['classify'];

export type ReplyInput = {
	on_prompt?: (prompt: string) => void;
	messages: readonly RequestMessage[];
	signal: AbortSignal;
	on_event: (event: ReplyEvent) => void;
	on_round?: (round: readonly unknown[]) => void;
	/** Open a fresh text transform for each request, including retries. */
	transform?: () =>
		| ((delta: string, final: boolean) => string)
		| undefined;
	/** Save the start of a streamed request. Call the returned function to discard its output before retrying. */
	checkpoint?: () => () => void;
	on_change?: (
		request: ChangeRequest,
		signal?: AbortSignal,
	) => Promise<ToolOutcome>;
	on_command?: (
		request: CommandRequest,
		signal?: AbortSignal,
	) => Promise<CommandOutcome>;
	on_task?: (
		request: ShellTaskRequest,
		signal: AbortSignal,
	) => Promise<CommandOutcome>;
	context?: ContextStore;
	classify?: Classify;
	widgets?: WidgetPort;
	views?: ViewPort;
	recall?: RecallPort;
	extra_tools?: readonly ExtraTool[];
	hooks?: ToolHooks;
	trace_script?: (parent_call_id: string) => TraceSubcall;
	steer?: () => readonly SteerMessage[];
	/** Compacts mid-turn and returns the messages to send instead. `added` is the tokens since the last request; without it that request did not fit. */
	compact?: (
		added?: number,
	) => Promise<readonly RequestMessage[] | undefined>;
};

export type ExtensionResult =
	| {
			kind: 'message';
			text: string | CommandReport;
			after?: () => void;
	  }
	| { kind: 'done'; after?: () => void };

export type HookedCall = {
	name: string;
	input: JsonObject;
};

export type ToolHooks = {
	before?(
		call: HookedCall,
		signal: AbortSignal,
	): Promise<string | undefined>;
	after?(
		call: HookedCall,
		result: ToolOutcome,
		signal: AbortSignal,
	): Promise<string | undefined>;
};

export type SteerMessage = {
	text: string;
	images?: readonly ImageAttachment[];
};

export type RecallHit = {
	session_id: string;
	title: string;
	updated: number;
	turn: number;
	role: 'user' | 'assistant';
	excerpt: string;
	agent?: string;
};

export type RecallPort = {
	search(query: string, limit: number): readonly RecallHit[];
};

export type ViewPort = {
	create(name: string, script: string): Promise<ToolOutcome>;
};

export type WidgetPort = {
	sources: WidgetSourceInfo[];
	watch(
		source: string,
		args: Record<string, string>,
	): Promise<string>;
	read(id: number): string;
	pin(id: number): string;
	unwatch(id: number): string;
};

export type SuggestInput = {
	messages: readonly ChatMessage[];
	signal: AbortSignal;
	record?: SideRecorder;
};

export type SideKind =
	| 'suggestion'
	| 'naming'
	| 'compaction'
	| 'classifier';

export type SideRequest = RequestRecord & { kind: SideKind };

export type SideRecorder = (record: RequestRecord) => void;

export type NameInput = {
	messages: readonly ChatMessage[];
	signal: AbortSignal;
	record?: SideRecorder;
};

export type TurnOutcome =
	| {
			type: 'check';
			command: string;
			status: 'passed' | 'failed' | 'aborted';
			exit_code: number | null;
			started_at: number;
			ended_at: number;
			output: string;
	  }
	| {
			type: 'revert';
			kind: 'undo' | 'rewind';
			files: boolean;
			reverted: number;
			stale: number;
			failed: number;
	  };

export type ChatModel = {
	reply(input: ReplyInput): Promise<void>;
	/** Optional side requests for tools, independent of the chat selection. */
	classifier?(
		signal: AbortSignal,
		on_request?: () => void,
	): Classify | undefined;
	outcome?(turn_ordinal: number, outcome: TurnOutcome): void;
	suggest?(input: SuggestInput): Promise<string | undefined>;
	name?(input: NameInput): Promise<string | undefined>;
	breakdown?(
		messages: readonly ChatMessage[],
	): ContextBreakdown | undefined;
	plan_compaction?(
		input: CompactionPlanInput,
	): CompactionPlan | undefined;
	summarize?(
		input: SummarizeInput,
	): Promise<{ summary: string; tokens: number }>;
};
