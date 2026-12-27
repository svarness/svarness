import {
	max_output_chars,
	type ChatMessage,
	type CommandOutcome,
	type CommandRequest,
	type CommandRun,
	type CommandRunner,
	type ShellTask,
	type ShellTaskRequest,
} from '@svarness/domain';
import { command_text } from '@svarness/rules';
import {
	append_command,
	output_note,
	record_command,
	run_command,
} from './command-run.ts';
import { error_text, failed_tool } from './tool-failure.ts';

type Foreground = {
	reply: ChatMessage;
	request: CommandRequest;
	signal: AbortSignal;
	bang?: CommandRun['bang'];
};

export function task_summary(task: ShellTask) {
	const exit =
		task.exit_code == null ? '' : ` (exit ${task.exit_code})`;

	return `Task ${task.id}: ${task.status.replace('_', ' ')}${exit}.`;
}

function task_result(
	task: ShellTask,
	inspect = false,
): CommandOutcome {
	const header = [
		task_summary(task),
		inspect && task.command,
		task.error,
		output_note(task),
	]
		.filter(Boolean)
		.join('\n');

	const { text, full } = command_text(task.output);

	return {
		task,
		text: text ? `${header}\n\n${text}` : header,
		...(full !== undefined && {
			unpaged_text: `${header}\n\n${full}`,
		}),
		is_error: false,
	};
}

/** The controller belongs to the process, never the turn or script. */
class Execution {
	readonly controller = new AbortController();
	readonly handoff = Promise.withResolvers<CommandOutcome>();
	readonly run: CommandRun;
	readonly card?: CommandRun;
	readonly reply?: ChatMessage;
	caller?: AbortSignal;
	finished?: Promise<CommandOutcome>;
	task: ShellTask;

	constructor(
		task: ShellTask,
		run: CommandRun,
		reply?: ChatMessage,
		caller?: AbortSignal,
	) {
		this.task = $state.raw(task);
		this.run = run;
		this.reply = reply;
		this.caller = caller;
		caller?.addEventListener('abort', this.stop, { once: true });

		if (reply) this.card = append_command(reply, { ...run });

		if (!caller) this.detach();
	}

	stop = () => this.controller.abort();

	detach() {
		this.caller?.removeEventListener('abort', this.stop);
		this.caller = undefined;
		const { command, cwd, output } = this.task;

		if (this.card) Object.assign(this.card, { command, cwd, output });
	}

	finish(run: CommandRun) {
		this.caller?.removeEventListener('abort', this.stop);

		if (!this.reply || !this.card) return;
		Object.assign(this.card, run);
		record_command(this.reply, this.card);
	}
}

/** Only snapshots survive process exit. A completed task must not retain the
 * original reply, the caller's signal or the runner's full output buffer. */
export class ShellTasks {
	#prefix = crypto.randomUUID().slice(0, 6);
	#next = 1;
	#records = $state.raw<
		(Execution | { task: ShellTask; caller?: never })[]
	>([]);
	#listeners = new Set<(task: ShellTask) => void>();
	#runner?: CommandRunner;
	#redact?: (text: string) => string;
	readonly foreground = $derived<readonly ShellTask[]>(
		this.#records
			.filter((entry) => entry.caller)
			.map((entry) => entry.task),
	);
	readonly items = $derived<readonly ShellTask[]>(
		this.#records
			.filter((entry) => !entry.caller)
			.map((entry) => entry.task),
	);

	constructor(
		runner?: CommandRunner,
		redact?: (text: string) => string,
	) {
		this.#runner = runner;
		this.#redact = redact;
	}

	on_complete(callback: (task: ShellTask) => void) {
		this.#listeners.add(callback);

		return () => {
			this.#listeners.delete(callback);
		};
	}

	#mask(text: string) {
		try {
			return this.#redact?.(text) ?? text;
		} catch {
			return '[unavailable]';
		}
	}

	#find(id: string) {
		return this.#records.find((entry) => entry.task.id === id);
	}

	#background(id: string, shared = false) {
		const entry = this.#find(id);

		if (
			!entry ||
			entry.caller ||
			(shared && entry.task.bang === '!!')
		)
			throw new Error(`Unknown task ${id}.`);

		return entry;
	}

	status(id: string) {
		return this.#background(id).task;
	}

	cancel(id: string) {
		const entry = this.#background(id);

		if (entry instanceof Execution) entry.stop();
	}

	background(id: string, wake = false) {
		const job = this.#find(id);

		if (!job?.caller || job.controller.signal.aborted)
			throw new Error(`No running foreground command ${id}.`);
		job.detach();
		job.task = { ...job.task, wake: job.task.bang !== '!!' && wake };
		// A transferred task goes first in the newest-first background list.
		this.#records = [
			job,
			...this.#records.filter((item) => item !== job),
		];
		job.handoff.resolve(task_result(job.task));

		return job.task;
	}

	start(request: CommandRequest, reply?: ChatMessage) {
		return this.#begin(request, reply).task;
	}

	async run({ request, reply, signal, bang }: Foreground) {
		signal.throwIfAborted();
		const job = this.#begin(request, reply, signal, bang);

		return Promise.race([job.finished!, job.handoff.promise]);
	}

	async call(
		request: ShellTaskRequest,
		signal: AbortSignal,
		reply?: ChatMessage,
	): Promise<CommandOutcome> {
		signal.throwIfAborted();

		try {
			if (request.action === 'start')
				return task_result(this.start(request, reply));
			const entry = this.#background(request.id, true);

			if (request.action === 'cancel' && entry instanceof Execution) {
				entry.stop();
				await entry.finished;
				signal.throwIfAborted();

				return task_result(this.status(request.id), true);
			}

			return task_result(entry.task, true);
		} catch (error) {
			signal.throwIfAborted();

			return failed_tool(error_text(error));
		}
	}

	#begin(
		request: CommandRequest,
		reply?: ChatMessage,
		caller?: AbortSignal,
		bang?: CommandRun['bang'],
	) {
		const runner = this.#runner;

		if (!runner) throw new Error('Shell commands are unavailable.');
		const id = `${this.#prefix}-${this.#next++}`;

		const run = {
			command: request.command,
			cwd: runner.cwd,
			status: 'running' as const,
			started_at: Date.now(),
			output: '',
			...(bang && { bang }),
		};

		const task: ShellTask = {
			...run,
			command: this.#mask(run.command),
			cwd: this.#mask(run.cwd),
			id,
			wake: !caller && !!request.wake,
		};

		const job = new Execution(task, run, reply, caller);
		this.#records = [job, ...this.#records];
		job.finished = run_command(
			runner,
			request,
			job.controller.signal,
			run,
			(output) => {
				job.task = { ...job.task, output: this.#mask(output) };

				// Live background output must not trigger transcript autosaves.
				if (job.card && job.caller) job.card.output = output;
			},
		).then((result) => {
			if (this.#records.includes(job)) this.#finish(job, result);

			return result;
		});

		return job;
	}

	#finish(job: Execution, result: CommandOutcome) {
		const { task, run, caller } = job;

		if (caller) {
			this.#records = this.#records.filter((item) => item !== job);
			job.finish(run);
			caller.throwIfAborted();

			return;
		}

		const { output, full_output_path, full_output_error } =
			result.command_output ?? {};

		const masked = {
			...run,
			command: task.command,
			cwd: task.cwd,
			output: this.#mask(run.output),
			...(run.error && { error: this.#mask(run.error) }),
		};

		job.finish(masked);

		const finished: ShellTask = {
			...task,
			...masked,
			output:
				output === undefined
					? masked.output
					: this.#mask(
							full_output_path
								? output.slice(-max_output_chars)
								: output,
						),
			...(full_output_path && {
				full_output_path: this.#mask(full_output_path),
			}),
			...(full_output_error && {
				full_output_error: this.#mask(full_output_error),
			}),
		};

		this.#records = this.#records.map((item) =>
			item === job ? { task: finished } : item,
		);

		for (const notify of this.#listeners) notify(finished);
	}

	clear() {
		for (const job of this.#records) {
			if (!(job instanceof Execution)) continue;
			job.stop();
			job.detach();
			job.finish({
				...job.run,
				command: job.task.command,
				cwd: job.task.cwd,
				output: job.task.output,
				status: 'stopped',
				exit_code: null,
				ended_at: Date.now(),
			});
		}

		this.#records = [];
	}
}
