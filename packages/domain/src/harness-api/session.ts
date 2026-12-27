import type { MailOutcome } from '../agents.js';
import type {
	CommandRequest,
	ShellTask,
} from '../command/contracts.js';
import type { SessionPeer } from '../peer-mail.js';
import type { UsageTotals } from '../usage.js';
import type { ExtensionJsonObject, ExtensionReply } from './index.js';
import type { ExtensionMessage } from './view.js';

type SessionEvent = {
	readonly id: string;
	readonly workspace: string;
	readonly signal: AbortSignal;
};

export type ExtensionSessionStart = SessionEvent & {
	readonly reason: 'new' | 'resume' | 'branch';
};

export type ExtensionSessionEnd = SessionEvent & {
	readonly reason: 'switch' | 'dispose';
};

export type ExtensionSessionHandler<T> = (
	event: T,
) => void | Promise<void>;

/** A local export handle. It contains no readable prompt or file contents. */
export type ExtensionTurnExport = { readonly turn: number };

export type ExtensionTraceSpan = {
	id: number;
	kind: 'request' | 'tool' | 'check';
	name: string;
	model: string | null;
	started_at: number;
	ended_at: number | null;
	duration: string | null;
	failed: boolean;
	interrupted?: boolean;
	exit_code: number | null;
};

export type ExtensionTrace = {
	capped: boolean;
	turns: readonly {
		turn: number;
		label: string;
		running: boolean;
		started_at: number;
		reverted: 'undo' | 'rewind' | null;
		failures: number;
		spans: readonly ExtensionTraceSpan[];
	}[];
};

export type ExtensionClassifierQuestion = { instructions: string } & (
	| { type: 'bool'; criteria: { true: string; false: string } }
	| { type: 'choice'; criteria: Record<string, string> }
	| { type: 'score'; criteria: string[] }
);

export type ExtensionClassifierAnswer =
	| { type: 'bool'; probability: number }
	| {
			type: 'choice';
			choice: string;
			probabilities: Record<string, number>;
			confidence: number;
	  }
	| { type: 'score'; score: number; confidence: number };

/** Visible transcript content, separate from the model input. */
export type MessageDisplay = {
	sender: string;
	body: string;
	/** Replaces the default “Message from …” title. */
	heading?: string;
	/** Append the first line of the body to the title, clipped to fit. */
	preview?: boolean;
	expanded?: boolean;
	changes?: number;
};

export type { CommandRequest, ShellTask };

export type ExtensionSession = {
	/** Masked snapshots of this session's shared background commands. */
	readonly tasks: {
		start(request: CommandRequest): Promise<Readonly<ShellTask>>;
		status(id: string): Promise<Readonly<ShellTask>>;
		cancel(id: string): Promise<Readonly<ShellTask>>;
		list(): Promise<readonly Readonly<ShellTask>[]>;
	};
	id(): string | undefined;
	identity(): SessionPeer;
	title(): string | undefined;
	rename(title: string): string;
	/** Queue a steering message and optionally follow its delivery. */
	enqueue(
		text: string,
		receipt?: (outcome: MailOutcome) => void,
		display?: MessageDisplay,
	): void;
	record_delivery(
		channel: string,
		post: { id: string; sender: string; reply_to?: string },
		recipient: string,
		outcome: MailOutcome,
	): void;
	/** Import retired storage. Retries must use the same durable destination ID. */
	legacy(key: string, destination: string): ExtensionJsonObject;
	call_tool(
		name: string,
		input?: ExtensionJsonObject,
		options?: { structured?: boolean },
	): Promise<string>;
	usage(): Readonly<UsageTotals>;
	/** Opt in to masked Markdown and view parts alongside the text fallback. */
	history(options?: {
		structured?: boolean;
		/** Include the same masked edits as a reply action. */
		changes?: boolean;
	}): readonly (ExtensionMessage & Pick<ExtensionReply, 'changes'>)[];
	model(): { provider?: string; model?: string; thinking?: string };
	/** Ask the classifier selected in F2. Unavailable or cancelled calls return undefined. */
	classify(input: {
		state: ExtensionJsonObject;
		questions: Record<string, ExtensionClassifierQuestion>;
		signal?: AbortSignal;
	}): Promise<Record<string, ExtensionClassifierAnswer> | undefined>;
	models(): Promise<
		readonly {
			readonly provider: string;
			readonly id: string;
			readonly name: string;
			readonly thinking: readonly string[];
			readonly context_window?: number;
		}[]
	>;
	/** Detached summaries. Prompts and titles are masked; turn numbers start at one. */
	turns(): {
		phase: string;
		title?: string;
		turns: readonly {
			turn: number;
			prompt: string;
			changes_applied: number;
		}[];
	};
	export_turn(turn: number): ExtensionTurnExport;
	trace(): ExtensionTrace | undefined;
	model_history(): string | undefined;
	redact(text: string): string;
	can_write(): boolean;
	allow_run(reason: string): Promise<boolean>;
};
