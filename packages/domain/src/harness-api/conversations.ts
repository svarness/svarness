import type {
	AgentStatus,
	Mail,
	MailOutcome,
	child_tools,
} from '../agents.js';
import type { ExtensionTool } from '../extra-tools.js';
import type { MessageDisplay } from './session.js';
import type { ExtensionMessage } from './view.js';
import type {
	ProvidedWorkspace,
	WorkspaceOperations,
	WorkspaceUserFiles,
} from './workspace.js';

export type ChildTool = (typeof child_tools)[number];

export type ChildModels = {
	providers: readonly string[];
	thinking: readonly string[];
	provider: string;
	model: string;
};

export type ChildSpec = {
	name: string;
	task: string;
	model?: string;
	thinking?: string;
	tools?: readonly ChildTool[];
	inherit_tool?(name: string): boolean;
	call?: string;
};

export type WorkspaceResult = {
	branch: string;
	kept: boolean;
	commits: number;
	diffstat: string;
	base?: string;
	note?: string;
};

export type WorkspaceHandle = {
	branch: string;
	close(): Promise<WorkspaceResult>;
};

export type LocalWorkspace = Omit<ProvidedWorkspace, 'ports'> & {
	ports: Omit<WorkspaceOperations, 'place'> & { root: string };
};

export type ExtensionDelivery = (outcome: MailOutcome) => void;

export type ExtensionInbox<T> = {
	readonly pending: readonly { mail: T }[];
	deliver(
		mail: T,
		text: string,
		source?: Mail | 'peer',
		receipt?: ExtensionDelivery,
		display?: MessageDisplay,
	): void;
	detach(): { mail: T; on_delivery?: ExtensionDelivery }[];
	take(matches?: (mail: T) => boolean): T[];
	interrupt(): void;
};

export type ChildConversation = {
	readonly name: string;
	readonly task: string;
	readonly model?: string;
	readonly thinking?: string;
	readonly call?: string;
	readonly status: AgentStatus;
	readonly active: boolean;
	readonly finished: boolean;
	readonly tool?: string;
	readonly accepts_messages: boolean;
	/** The latest answer, with ordered parts when it contains generated views. */
	readonly report: Pick<Mail, 'commands' | 'changes'> &
		Omit<ExtensionMessage, 'role'>;
	readonly transcript: readonly ExtensionMessage[];
	readonly error?: string;
	/** Resolves after the last turn and any nested conversations have drained. */
	readonly closed: Promise<void>;
	deliver(
		text: string,
		mail?: Mail,
		receipt?: ExtensionDelivery,
		display?: MessageDisplay,
	): boolean;
	run(): Promise<void>;
	stop(): void;
	finish(): void;
	dispose(): void;
};

/** One parent conversation and the children created by this extension. */
export type ConversationScope = {
	readonly children: readonly ChildConversation[];
	readonly cwd?: string;
	readonly queue: ExtensionInbox<Mail>;
	readonly workspace_files?: WorkspaceUserFiles;
	/** Local operations for an existing checkout. The caller manages its lifetime. */
	readonly checkout?: (
		root: string,
	) => Promise<LocalWorkspace['ports']>;
	readonly mail_history?: {
		/** Include messages saved before extensions had individual mailboxes. */
		load(options?: { include_legacy?: boolean }): Mail[];
		save(mail: Mail, delivery: Mail['deliveries'][number]): void;
	};
	models?(): ChildModels;
	current(): boolean;
	session_of(name: string): string | undefined;
	/** The caller owns any supplied workspace and can release it after closed. */
	create(
		spec: ChildSpec,
		tools?: readonly ExtensionTool[],
		ports?: WorkspaceOperations | LocalWorkspace['ports'],
		bind?: (scope: ConversationScope) => {
			tools: readonly ExtensionTool[];
			dispose(): Promise<void>;
		},
	): ChildConversation;
};
