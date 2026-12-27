import {
	max_output_chars,
	type ChatMessage,
	type CommandOutcome,
	type CommandRequest,
	type CommandResult,
	type CommandRun,
	type CommandRunner,
} from '@svarness/domain';
import { command_text } from '@svarness/rules';
import { command_marker } from './markers.ts';
import { error_text } from './tool-failure.ts';

const flush_ms = 100;

export function command_note(run: CommandRun) {
	const command = run.tool ?? run.command;
	const name = `\`${command.replace(/\s+/g, ' ').slice(0, 200)}\``;

	if (run.tool === 'codemode' && run.exit_code)
		return 'Codemode failed.';

	if (run.tool) return `${run.exit_code ? 'Failed' : 'Ran'} ${name}.`;

	switch (run.status) {
		case 'running':
			return `Running command ${name}.`;
		case 'declined':
			return `Declined command ${name}.`;
		case 'blocked':
			return `Command ${name} was blocked by a rule.`;
		case 'timed_out':
			return `Command ${name} timed out.`;
		case 'stopped':
			return `Command ${name} was stopped.`;
		case 'failed':
			return `Command ${name} could not start.`;
		case 'done':
			return `Ran ${name}: exit code ${run.exit_code ?? 'none'}.`;
		default:
			return `Command ${name} did not finish.`;
	}
}

export const command_failed = (
	run: Pick<CommandRun, 'status' | 'exit_code'>,
) => run.status !== 'done' || run.exit_code !== 0;

export function commands_summary(
	commands: readonly CommandRun[] | undefined,
) {
	if (!commands?.length) return '';
	const failed = commands.filter(command_failed).length;
	const noun = commands.length === 1 ? 'command' : 'commands';

	return `${commands.length} ${noun} run${failed ? `, ${failed} failed` : ''}`;
}

export function output_note(
	result: Pick<
		CommandResult,
		'full_output_path' | 'full_output_error'
	>,
) {
	if (result.full_output_path)
		return `Full output: ${result.full_output_path}`;

	if (result.full_output_error)
		return `Could not save full output: ${result.full_output_error}`;

	return '';
}

function result_text(
	run: CommandRun,
	result: CommandResult,
	{ text, cut_to }: ReturnType<typeof command_text>,
) {
	const ended =
		run.status === 'timed_out'
			? 'Timed out; the process group was stopped.'
			: `Exit code ${run.exit_code ?? 'none'}.`;

	const lines = cut_to === 1 ? 'line' : `${cut_to} lines`;

	const header = [
		ended,
		cut_to && `Showing the last ${lines}.`,
		output_note(result),
		result.omitted &&
			`The first ${result.omitted} characters are not included here.`,
	]
		.filter(Boolean)
		.join('\n');

	return `${header}\n\n${text || '(no output)'}`;
}

export function append_command(reply: ChatMessage, card: CommandRun) {
	reply.commands ??= [];
	reply.commands.push(card);

	if (!card.bang)
		reply.text += command_marker(reply.commands.length - 1);

	return reply.commands.at(-1)!;
}

export async function run_command(
	runner: CommandRunner,
	request: CommandRequest,
	signal: AbortSignal,
	run: CommandRun,
	on_live: (output: string) => void,
): Promise<CommandOutcome> {
	let live = '';
	let timer: ReturnType<typeof setTimeout> | undefined;

	try {
		const result = await runner.run(request.command, {
			timeout_ms:
				request.timeout_seconds === undefined
					? undefined
					: Math.ceil(request.timeout_seconds * 1000),
			signal,
			on_output: (text) => {
				live = (live + text).slice(-max_output_chars);
				timer ??= setTimeout(() => {
					timer = undefined;
					on_live(live);
				}, flush_ms);
			},
		});

		const note = output_note(result);
		run.output = (
			note ? `${result.output}\n${note}` : result.output
		).slice(-max_output_chars);
		run.exit_code = result.exit_code;
		run.status = 'done';

		if (result.timed_out) run.status = 'timed_out';

		if (signal.aborted) run.status = 'stopped';

		const shown = command_text(result.output);

		return {
			exit_code: result.exit_code,
			text: result_text(run, result, shown),
			...(shown.full !== undefined && {
				unpaged_text: result_text(run, result, { text: shown.full }),
			}),
			// A script gets the run's own facts; the model still reads text.
			command_output: {
				output: result.output,
				exit_code: result.exit_code,
				timed_out: result.timed_out,
				truncated: result.omitted > 0,
				omitted: result.omitted,
				duration_ms: Date.now() - (run.started_at ?? Date.now()),
				...(result.full_output_path !== undefined && {
					full_output_path: result.full_output_path,
				}),
				...(result.full_output_error !== undefined && {
					full_output_error: result.full_output_error,
				}),
			},
			is_error: command_failed(run),
		};
	} catch (error) {
		run.status = signal.aborted ? 'stopped' : 'failed';
		run.output = live;
		run.error = error_text(error);

		return {
			text: `Running the command failed: ${run.error}`,
			is_error: true,
		};
	} finally {
		clearTimeout(timer);
		run.ended_at = Date.now();
	}
}

export function record_command(reply: ChatMessage, run: CommandRun) {
	if (run.bang || run.ended_at === undefined) return;
	reply.telemetry ??= { requests: [], tools: [] };
	reply.telemetry.commands ??= [];
	reply.telemetry.commands.push({
		command: run.command,
		status: run.status,
		exit_code: run.exit_code ?? null,
		started_at: run.started_at ?? run.ended_at,
		ended_at: run.ended_at,
	});
}
