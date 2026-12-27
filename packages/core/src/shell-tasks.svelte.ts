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
		this.task = task;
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
	#active = new Map<string, Execution>();
	#listeners = new Set<(task: ShellTask) => void>();
	#runner?: CommandRunner;
	#redact?: (text: string) => string;
	#items = $state.raw<readonly ShellTask[]>([]);
	#foreground = $state.raw<readonly ShellTask[]>([]);

	constructor(
		runner?: CommandRunner,
		redact?: (text: string) => string,
	) {
		this.#runner = runner;
		this.#redact = redact;
	}

	get items() {
		return this.#items;
	}
	get foreground() {
		return this.#foreground;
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

	status(id: string) {
		const task = this.#items.find((item) => item.id === id);

		if (!task) throw new Error(`Unknown task ${id}.`);

		return task;
	}

	cancel(id: string) {
		this.status(id);
		this.#active.get(id)?.stop();
	}

	background(id: string, wake = false) {
		const job = this.#active.get(id);

		if (!job?.caller || job.controller.signal.aborted)
			throw new Error(`No running foreground command ${id}.`);
		job.detach();
		this.#foreground = this.#foreground.filter(
			(task) => task.id !== id,
		);
		job.task = { ...job.task, wake: job.task.bang !== '!!' && wake };
		this.#items = [job.task, ...this.#items];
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
			const task = this.status(request.id);

			if (task.bang === '!!')
				throw new Error(`Unknown task ${request.id}.`);

			if (request.action === 'cancel') {
				this.cancel(request.id);
				await this.#active.get(request.id)?.finished;
				signal.throwIfAborted();
			}

			return task_result(this.status(request.id), true);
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
		this.#active.set(id, job);

		if (caller) this.#foreground = [task, ...this.#foreground];
		else this.#items = [task, ...this.#items];
		job.finished = run_command(
			runner,
			request,
			job.controller.signal,
			run,
			(output) => {
				if (!this.#active.has(id)) return;
				this.#publish(job, {
					...job.task,
					output: this.#mask(output),
				});

				// Live background output must not trigger transcript autosaves.
				if (job.card && job.caller) job.card.output = output;
			},
		).then((result) => {
			if (this.#active.delete(id)) this.#finish(job, result);

			return result;
		});

		return job;
	}

	#publish(job: Execution, next: ShellTask) {
		job.task = next;

		const replace = (item: ShellTask) =>
			item.id === next.id ? next : item;

		if (job.caller) this.#foreground = this.#foreground.map(replace);
		else this.#items = this.#items.map(replace);
	}

	#finish(job: Execution, result: CommandOutcome) {
		const { task, run, caller } = job;

		if (caller) {
			this.#foreground = this.#foreground.filter(
				(item) => item.id !== task.id,
			);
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
		this.#publish(job, {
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
		});

		for (const notify of this.#listeners) notify(job.task);
	}

	clear() {
		for (const job of this.#active.values()) {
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

		this.#active.clear();
		this.#items = [];
		this.#foreground = [];
	}
}
