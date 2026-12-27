import { command_failed } from '@svarness/core';
import type {
	ChangeStatus,
	CommandRun,
	FileChange,
	ShellTask,
} from '@svarness/domain';
import {
	ansi_spans,
	log_tail,
	type AnsiSpan,
} from '../ansi-spans.ts';
import { clip_unbroken } from '../clip-unbroken.ts';
import { clip_text } from '../code-lines.ts';
import { duration_text, line_noun, seconds } from '../format.ts';
import type { TextWidth } from '../markdown/text.ts';
import type { ThemeColors } from '../theme/palettes.ts';

const review_labels = {
	pending: 'Awaiting review',
	declined: 'Declined',
	blocked: 'Blocked by a rule',
} as const;

const command_status_labels = {
	...review_labels,
	running: 'Running',
	timed_out: 'Timed out',
	stopped: 'Stopped',
	failed: 'Could not start',
} as const;

const change_labels: Record<ChangeStatus, string> = {
	...review_labels,
	applying: 'Writing',
	applied: 'Edited',
	stale: 'Changed on disk, not written',
	failed: 'Failed',
	reverted: 'Reverted',
};

export const diff_not_saved_text = 'diff not saved';

export type CommandTone = 'success' | 'warning' | 'danger' | 'muted';

export function command_label(run: CommandRun) {
	if (run.status === 'done')
		return command_failed(run) ? 'Failed' : 'Ran';

	return command_status_labels[run.status];
}

export function command_tone(run: CommandRun): CommandTone {
	if (!command_failed(run)) return 'success';

	if (run.status === 'pending' || run.status === 'running')
		return 'warning';

	if (['declined', 'stopped', 'blocked'].includes(run.status))
		return 'muted';

	return 'danger';
}

export function change_tone(status: ChangeStatus): CommandTone {
	if (status === 'applied') return 'success';

	if (status === 'pending' || status === 'applying') return 'warning';

	if (status === 'declined' || status === 'reverted') return 'muted';

	return 'danger';
}

export const is_created = (change: Pick<FileChange, 'before'>) =>
	change.before === null;

export const change_label = (
	status: ChangeStatus,
	created: boolean,
) =>
	status === 'applied' && created ? 'Created' : change_labels[status];

function command_detail(run: CommandRun, end = run.ended_at) {
	const parts: string[] = [];

	if (
		!run.tool &&
		run.exit_code !== undefined &&
		run.exit_code !== null
	)
		parts.push(`exit ${run.exit_code}`);

	if (run.started_at !== undefined && end !== undefined) {
		const elapsed = end - run.started_at;
		parts.push(run.tool ? duration_text(elapsed) : seconds(elapsed));
	}

	return parts.join('  ');
}

export function task_heading(task: ShellTask, now?: number) {
	const detail = command_detail(task, task.ended_at ?? now);

	return [task.id, command_label(task), detail]
		.filter(Boolean)
		.join('  ');
}

export function command_outcome(run: CommandRun) {
	if (run.status !== 'done')
		return command_status_labels[run.status].toLowerCase();

	if (run.tool) return run.exit_code ? 'error' : 'done';

	return run.exit_code == null
		? 'no exit code'
		: `exit ${run.exit_code}`;
}

export function output_line_count(output: string) {
	return output ? output.replace(/\n$/, '').split('\n').length : 0;
}

export function output_summary(
	run: Pick<CommandRun, 'output' | 'status'>,
) {
	if (run.status === 'running') return 'Output (live)';
	const count = output_line_count(run.output);

	return `Output (${count} ${line_noun(count)})`;
}

export const command_one_line = (command: string) =>
	command.replace(/\s*\n\s*/g, ' ');

export function output_heading(
	run: CommandRun,
	{
		open,
		room,
		measure,
		marker,
		latest,
		theme,
	}: {
		open: boolean;
		room: number;
		measure: TextWidth;
		marker: string;
		latest: boolean;
		theme: Pick<ThemeColors, 'muted'>;
	},
): AnsiSpan[] {
	const label = command_label(run);
	const prompt = ' ' + (run.tool ? '' : (run.bang ?? '$') + ' ');
	const detail = command_detail(run);
	const suffix = (detail && '  ' + detail) + (latest ? '   ^O' : '');

	const width =
		Math.min(room, 80) - measure(marker + label + prompt + suffix);

	const command = open
		? run.command
		: clip_text(command_one_line(run.command), width, measure);

	return [
		{ text: label, style: { bold: true } },
		{ text: prompt + command },
		{ text: suffix, style: { fg: theme.muted } },
	];
}

export const opens_failed = (run: CommandRun) =>
	command_tone(run) === 'danger';

export function output_tail(output: string, count: number) {
	const hidden =
		count > 0 ? Math.max(0, output_line_count(output) - count) : 0;

	function body(
		theme: ThemeColors,
		width: number,
		measure: TextWidth,
	) {
		const spans = ansi_spans(output.replace(/\n$/, ''), theme);

		return log_tail(spans, hidden, (line) =>
			clip_unbroken(line, width, measure),
		);
	}

	return { hidden, body };
}
