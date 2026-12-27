import type { ToolOutcome } from '../extra-tools.js';

export type CommandStatus =
	| 'running'
	| 'done'
	| 'failed'
	| 'timed_out'
	| 'stopped'
	| 'pending'
	| 'declined'
	| 'blocked';

export type CommandRun = {
	command: string;
	bang?: '!' | '!!';
	cwd: string;
	tool?: string;
	script?: string;
	status: CommandStatus;
	exit_code?: number | null;
	output: string;
	started_at?: number;
	ended_at?: number;
	error?: string;
};

export type CommandRequest = {
	command: string;
	timeout_seconds?: number;
	wake?: boolean;
};

export type ShellTask = Omit<CommandRun, 'tool' | 'script'> &
	Pick<CommandResult, 'full_output_path' | 'full_output_error'> & {
		id: string;
		started_at: number;
		wake: boolean;
	};

export type ShellTaskRequest =
	| ({ action: 'start' } & CommandRequest)
	| { action: 'status' | 'cancel'; id: string };

export type CommandOutcome = Pick<CommandRun, 'exit_code'> &
	ToolOutcome & {
		task?: ShellTask;
		/** The same result before paging, for scripts and the context store. */
		unpaged_text?: string;
		/** A finished command's own facts, for a script. Absent when nothing ran. */
		command_output?: CommandOutput;
	};

export type CommandResult = {
	exit_code: number | null;
	timed_out: boolean;
	output: string;
	omitted: number;
	full_output_path?: string;
	full_output_error?: string;
};

/**
 * A finished command as a script receives it: the runner's combined output
 * without the header and notes written for the model, and what the run cost.
 */
export type CommandOutput = {
	output: string;
	exit_code: number | null;
	timed_out: boolean;
	/** The command printed more than `output` keeps. */
	truncated: boolean;
	/** How many characters the runner dropped from the start of the output. */
	omitted: number;
	/** From just before the command started to its result. */
	duration_ms: number;
	full_output_path?: string;
	full_output_error?: string;
};

export type CommandRunner = {
	cwd: string;
	run(
		command: string,
		options: {
			timeout_ms?: number;
			signal: AbortSignal;
			on_output: (text: string) => void;
		},
	): Promise<CommandResult>;
};

export type CommandRecord = {
	command: string;
	status: CommandStatus;
	exit_code: number | null;
	started_at: number;
	ended_at: number;
};
