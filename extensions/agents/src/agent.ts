import type {
	ChildConversation,
	ChildSpec,
	LocalWorkspace,
	ProvidedWorkspace,
	WorkspaceResult,
} from 'svarness';
import { error_text } from './checked-tool.ts';
import { team_display } from './support.ts';

export type AgentSpec = ChildSpec & { workspace?: string };

export type AgentWorkspace = LocalWorkspace | ProvidedWorkspace;

export type BranchLanding = 'published' | 'merged' | 'kept';

export type HandBack =
	| { phase: 'working' }
	| { phase: 'lost'; error: string }
	| {
			phase: 'returned' | 'publishing' | 'asking' | 'merging';
			result: WorkspaceResult;
	  }
	| { phase: BranchLanding; result: WorkspaceResult; detail: string };

export type MergeQuestion = Pick<
	WorkspaceResult,
	'branch' | 'commits' | 'diffstat'
> & { agent: string };

/** Team state outlives a turn, and workspace hand-back outlives the conversation. */
export class Agent implements ChildConversation {
	readonly child: ChildConversation;
	readonly branch?: string;
	readonly sandbox?: string;
	readonly notes: readonly string[];
	readonly closed: Promise<void>;
	latest_status?: string;
	hand_back: HandBack = { phase: 'working' };
	prompt_branch = true;
	dismissed = false;

	constructor(
		child: ChildConversation,
		place?: string,
		workspace?: AgentWorkspace,
	) {
		this.child = child;
		this.branch = workspace?.branch;
		this.sandbox =
			workspace && place !== 'worktree' ? place : undefined;
		this.notes = workspace?.notes ?? [];
		this.closed = workspace
			? child.closed.then(async () => {
					try {
						const result = await workspace.close();
						this.hand_back = { phase: 'returned', result };
					} catch (error) {
						this.hand_back = {
							phase: 'lost',
							error: error_text(error),
						};
					}
				})
			: child.closed;
	}

	get result() {
		return 'result' in this.hand_back
			? this.hand_back.result
			: undefined;
	}

	get name() {
		return this.child.name;
	}
	get task() {
		return this.child.task;
	}
	get model() {
		return this.child.model;
	}
	get thinking() {
		return this.child.thinking;
	}
	get call() {
		return this.child.call;
	}
	get status() {
		return this.child.status;
	}
	get active() {
		return this.child.active;
	}
	get finished() {
		return this.child.finished;
	}
	get tool() {
		return this.child.tool;
	}
	get accepts_messages() {
		return this.child.accepts_messages;
	}
	get transcript() {
		return this.child.transcript;
	}
	get error() {
		return this.child.error;
	}
	get report() {
		const { text, commands, changes } = this.child.report;

		return {
			text: text || '(The reply has no text.)',
			changes,
			commands: commands?.filter((run) => run.tool !== 'codemode'),
		};
	}

	deliver(...args: Parameters<ChildConversation['deliver']>) {
		const [text, mail, receipt, display] = args;

		return this.child.deliver(
			text,
			mail,
			receipt,
			display ?? (mail && team_display(mail)),
		);
	}
	run() {
		return this.child.run();
	}
	stop() {
		this.child.stop();
	}
	finish() {
		this.child.finish();
	}
	dispose() {
		this.child.dispose();
	}
}
