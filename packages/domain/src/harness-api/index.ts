import type { ChangeReport, FileChange } from '../change-report.js';
import type { CommandReport } from '../command/report.js';
import type { ExtensionTool, ToolOutcome } from '../extra-tools.js';
import type { MentionProvider } from '../peer-mail.js';
import type { ExtensionTheme, ThemePalette } from '../theme.js';
import type {
	ChildConversation,
	ConversationScope,
	ExtensionInbox,
} from './conversations.js';
import type {
	ExtensionSession,
	ExtensionSessionEnd,
	ExtensionSessionHandler,
	ExtensionSessionStart,
} from './session.js';
import type {
	ExtensionInput,
	ExtensionSetting,
	ExtensionSettingsGroup,
} from './settings.js';
import type { ExtensionMessage, ExtensionView } from './view.js';
import type {
	WorkspaceAdapter,
	WorkspaceOperations,
} from './workspace.js';

export type * from '../command/report.js';

export type { ExtensionTheme, ThemePalette };

export type * from '../change-report.js';

export type * from './conversations.js';

export type {
	AgentStatus as ChildStatus,
	Mail,
	MailKind,
	MailOutcome,
} from '../agents.js';

export type * from '../peer-mail.js';

export type * from './workspace.js';

export type * from './session.js';

export type * from './settings.js';

export type * from './view.js';

export type {
	ExtensionCheckedTool,
	ExtensionTool,
	ExtensionToolArguments,
	ExtensionToolResult,
} from '../extra-tools.js';

export type ExtensionJson =
	| string
	| number
	| boolean
	| null
	| readonly ExtensionJson[]
	| ExtensionJsonObject;

export type ExtensionJsonObject = {
	readonly [key: string]: ExtensionJson;
};

/** One provider-native content part, sent only with the current turn. */
export type ExtensionAttachment = ExtensionJsonObject & {
	readonly type: string;
};

export type ExtensionToolCall = {
	name: string;
	input: ExtensionJsonObject;
};

export type ExtensionQuestion = {
	title?: string;
	question: string;
	options?: readonly { label: string; description?: string }[];
	multi_select?: boolean;
	free_text?: boolean;
};

export type ExtensionSelection = {
	picked: readonly string[];
	text?: string;
};

export type ExtensionForm = {
	readonly max_options: number;
	readonly max_questions: number;
	parse(
		input: ExtensionJson,
	):
		| { questions: readonly ExtensionQuestion[] }
		| { problem: string };
	selection(answer: ExtensionSelection): {
		text?: string;
		label: string;
	};
};

export type PrivateRedactions = readonly (readonly string[])[];

export type ExtensionPrivateFile = {
	readonly path: string;
	read(): string;
	write(text: string): void;
	/** Read and atomically replace the current document under one writer lock. */
	update(change: (text: string) => string): void;
};

export type ExtensionStorage = {
	get(key: string): ExtensionJson | undefined;
	set(key: string, value: ExtensionJson): void;
	delete(key: string): void;
};

export type ExtensionSecrets = {
	get(name: string): Promise<string | undefined>;
	set(name: string, value: string): Promise<void>;
	delete(name: string): Promise<void>;
};

export type ExtensionFeedRow = {
	id: string;
	label: string;
	detail: string;
};

export type ExtensionPrompt = {
	title: string;
	text?: string;
	detail?: string;
	footer?: string;
	error?: string;
} & (
	| {
			kind: 'pick';
			options: readonly {
				id: string;
				label: string;
				description?: string;
				/** Additional filter text that isn't displayed in the picker. */
				search?: string;
			}[];
			empty?: string;
	  }
	| {
			kind: 'input' | 'secret';
			value?: string;
			placeholder?: string;
			allow_empty?: boolean;
	  }
	| { kind: 'busy' }
	| {
			kind: 'feed';
			selectable?: boolean;
			empty?: string;
			subscribe(
				publish: (rows?: readonly ExtensionFeedRow[]) => void,
			): () => void;
	  }
);

export type ExtensionFeed = Extract<
	ExtensionPrompt,
	{ kind: 'feed' }
>;

export type ExtensionComposer = {
	text(): string;
	caret(): number;
	set(text: string, caret?: number): void;
	insert(text: string): void;
	meter(): { update(level: number): void; stop(): void } | undefined;
};

export type ExtensionKeyEvent = {
	name: string;
	ctrl: boolean;
	meta: boolean;
	shift: boolean;
	kind: 'press' | 'repeat' | 'release';
};

export type ExtensionKeyHandler = (
	event: ExtensionKeyEvent,
	ctx: ExtensionContext,
) => boolean | void;

/** How to build the environment for one child process. */
export type ProcessEnvOptions = {
	/**
	 * 'inherit' copies the current environment. 'empty' starts with no variables.
	 * 'workspace' copies everything except GIT_DIR, GIT_COMMON_DIR, GIT_WORK_TREE
	 * and GIT_INDEX_FILE. Other variables, including credentials, are inherited.
	 */
	base: 'inherit' | 'workspace' | 'empty';
	/** Exact variable names to remove from the base, not patterns. */
	unset?: readonly string[];
	/** Applied last, even for names removed by the base or unset. */
	set?: Readonly<Record<string, string>>;
};

export type ConversationView = {
	child: ChildConversation;
	branch?: string;
	hint?: string;
	send(text: string): void;
	back(): void;
};

export type SavedConversation = {
	id: string;
	name: string;
	hide(): boolean;
};

export type ExtensionFooter = { text: string; click(): void };

/** Display content from one assistant reply, not the current working tree. */
export type ExtensionReply = Readonly<
	Pick<ExtensionMessage, 'text' | 'parts'>
> & {
	/** Recorded edits in order. An omitted change has no saved file contents. */
	readonly changes?: readonly Readonly<FileChange>[];
};

export type ExtensionReplyAction = {
	readonly label: string;
	readonly visible?: (reply: ExtensionReply) => boolean;
	run(
		reply: ExtensionReply,
		ctx: ExtensionContext,
	): ExtensionAnswer<void>;
};

export type ExtensionContext = {
	readonly call_token?: object;
	cwd: string;
	signal: AbortSignal;
	readonly storage: ExtensionStorage;
	readonly secrets: ExtensionSecrets;
	readonly session?: ExtensionSession;
	readonly composer?: ExtensionComposer;
	readonly attachments?: {
		readonly provider: string;
		readonly model: string;
		/** Keep text in chat; optionally send model_text instead for this turn. */
		send(
			text: string,
			part: ExtensionAttachment,
			options?: { model_text?: string },
		): Promise<void>;
	};
	set_status(text: string): void;
	after_command(callback: () => void): void;
	ui: {
		/** Receive the resolved palette immediately and on each theme change. */
		watch_theme(
			listener: (theme: Readonly<ThemePalette>) => void,
		): () => void;
		panel(
			prompt: ExtensionPrompt,
			signal?: AbortSignal,
		): Promise<string | undefined>;
		/**
		 * Queue a full-screen view without replacing the chat draft. Only
		 * available with a mounted terminal. Resolves when the view closes.
		 * Esc closes by default. The optional signal cancels a queued or
		 * open view, as do session changes and extension unload.
		 * @example
		 * await ctx.ui.view?.({
		 *   title: 'Preview',
		 *   render: ({ width }) => ({ type: 'text', content: width + ' columns' }),
		 * });
		 */
		view?: (
			view: ExtensionView,
			signal?: AbortSignal,
		) => Promise<void>;
		/**
		 * Open and focus a view alongside chat, replacing the previous side view.
		 * Returns immediately. Alt+S switches focus; Esc in the view closes it.
		 * Cancellation, session changes and unload close it too.
		 */
		side_view?: (view: ExtensionView, signal?: AbortSignal) => void;
		view_conversation(view?: ConversationView): void;
		saved_conversations(): readonly SavedConversation[];
		parent_conversation(): string | undefined;
		resume_conversation(id: string): void;
		form(
			questions: readonly ExtensionQuestion[],
			options?: { queue?: boolean },
		): Promise<readonly ExtensionSelection[] | undefined>;
		confirm(question: string, detail?: string): Promise<boolean>;
		select(
			question: string,
			options: readonly string[],
		): Promise<string | undefined>;
		input(question: string): Promise<string | undefined>;
		secret(question: string): Promise<string | undefined>;
		notify(text: string): void;
		/** True for a host write or terminal copy attempt, not a confirmed paste. */
		copy_text?(text: string): Promise<boolean>;
	};
};

export type ExtensionAnswer<T> = T | void | Promise<T | void>;

export type ToolCallHandler = (
	call: ExtensionToolCall,
	ctx: ExtensionContext,
) => ExtensionAnswer<{ block: true; reason?: string }>;

export type ToolResultHandler = (
	result: ExtensionToolCall & ToolOutcome,
	ctx: ExtensionContext,
) => ExtensionAnswer<{ text: string }>;

/** One provider request, before paragraph separators and tool activity. */
export type MessageTransformHandler = (event: {
	/** Opaque identity for buffering across chunks of this request. */
	readonly stream: object;
	readonly user: string;
	/** Request-only text supplied for this message's attachment, if any. */
	readonly model_text?: string;
	/** The next text chunk, or an empty string on the final call. */
	readonly assistant: string;
	readonly final: boolean;
}) => { user?: string; assistant?: string } | void;

export type FilesChangedHandler = (
	changes: { files: readonly string[] },
	ctx: ExtensionContext,
) => ExtensionAnswer<string>;

export type ExtensionSlashCommand = {
	name: string;
	description: string;
	takes_args?: boolean;
	changes?: boolean;
	get_argument_completions?(
		prefix: string,
		context?: {
			saved_conversations(): readonly Pick<
				SavedConversation,
				'id' | 'name'
			>[];
		},
	): Extract<ExtensionPrompt, { kind: 'pick' }>['options'];
	run(
		args: string,
		ctx: ExtensionContext,
	): ExtensionAnswer<string | CommandReport>;
};

/** Host events and the handler each one takes. `dispose` runs on unload. */
export type ExtensionEvents = {
	ready: (ctx: ExtensionContext) => void | Promise<void>;
	session_start: ExtensionSessionHandler<ExtensionSessionStart>;
	session_end: ExtensionSessionHandler<ExtensionSessionEnd>;
	user_sent: () => void;
	blur: () => void;
	project_trust: (trusted: boolean) => void;
	key: ExtensionKeyHandler;
	tool_call: ToolCallHandler;
	tool_result: ToolResultHandler;
	message_transform: MessageTransformHandler;
	files_changed: FilesChangedHandler;
	dispose: () => void;
};

export type HarnessApi = {
	/** Resolve optional libraries shipped alongside the running CLI. */
	readonly runtime_url: string;
	/** A handle to the current session, invalidated on switch or unload. */
	session(signal: AbortSignal): ExtensionSession | undefined;
	/** Refresh consumers after a dynamic contribution changes. */
	invalidate(): void;
	/** The current session's child conversations for this extension. */
	conversations(): ConversationScope | undefined;
	/** A queue attached to the active conversation. */
	inbox<T>(): ExtensionInbox<T>;
	register_footer(read: () => ExtensionFooter | undefined): void;
	/** Add a clickable action to matching completed assistant replies. */
	register_reply_action(action: ExtensionReplyAction): void;
	register_notice(read: () => string): void;
	register_usage_detail(
		read: (name: string) => string | undefined,
	): void;
	register_mentions(
		provider: MentionProvider,
	): (indicator?: string) => void;
	readonly interactive: boolean;
	readonly cwd: string;
	readonly config_dir: string;
	/** This extension's stored secrets, the same ones `ctx.secrets` reads. */
	readonly secrets: ExtensionSecrets;
	readonly events: {
		on(
			topic: string,
			handler: (data: ExtensionJson) => void | Promise<void>,
		): () => void;
		emit(topic: string, data: ExtensionJson): void;
	};
	ui(signal: AbortSignal): ExtensionContext['ui'];
	on<E extends keyof ExtensionEvents>(
		event: E,
		handler: ExtensionEvents[E],
	): void;
	trusted(): boolean;
	request_trust(why: string): void;
	notify(text: string): void;
	/** Offer a value under a key during setup. */
	provide<T>(key: string, value: T): void;
	/** Values are owned and validated by the consuming extension. */
	provided(key: string): readonly unknown[];
	register_redactions(read: () => readonly string[]): () => void;
	register_command(command: ExtensionSlashCommand): void;
	register_setting(setting: ExtensionInput<number>): () => number;
	register_setting(
		setting: ExtensionSetting | ExtensionInput<string>,
	): () => string;
	register_settings_group(group: ExtensionSettingsGroup): void;
	open_url(url: string): Promise<boolean>;
	register_tool(tool: ExtensionTool): void;
	register_tools(tools: readonly ExtensionTool[]): void;
	register_tool_source(
		names: readonly string[],
		read: () => readonly ExtensionTool[],
	): void;
	register_theme(theme: ExtensionTheme): void;
	register_skills(path: string): void;
	helpers: {
		form: ExtensionForm;
		/**
		 * Build a fresh env for spawn or execFile. Does not run a command,
		 * change process.env, select a working directory or disable prompts.
		 * @example
		 * const env = api.helpers.process_env({ base: 'workspace', set: { LC_ALL: 'C' } });
		 * spawn('git', ['status'], { cwd: api.cwd, env });
		 */
		process_env(
			options: ProcessEnvOptions,
		): Record<string, string | undefined>;
		private_file(
			path: string,
			options?: { redact: PrivateRedactions },
		): ExtensionPrivateFile;
		fetch_no_idle_timeout(
			input: string | URL | Request,
			init?: RequestInit,
		): Promise<Response>;
		inside(path: string, root: string): boolean;
		git_identity(cwd: string): Promise<{
			name: string;
			email: string;
			args: readonly string[];
			note?: string;
		}>;
		change_report(report: ChangeReport): string;
		workspace(adapter: WorkspaceAdapter): WorkspaceOperations;
		text(value: ExtensionJson | undefined): string;
		/** The message of a thrown value. */
		error_text(cause: unknown): string;
		/** Whether a thrown value is an Error with this `code`, such as ENOENT. */
		has_code(cause: unknown, code: string): boolean;
		redact(text: string): string;
		destructive(
			command: string,
			cwd: string,
		): Promise<string | undefined>;
	};
};
