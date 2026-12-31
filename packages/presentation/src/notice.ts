import type { DirectiveArgs } from '@svarness/directives';
import type { CommandReport, ReportRow } from '@svarness/domain';
import type { AnsiSpan } from './ansi-spans.ts';

export type StartupNotice = { restored?: boolean; text: string };

export type NoticePart = AnsiSpan & {
	href?: string;
	role?: 'heading' | 'failure';
};

export type NoticeDirective = {
	directive: string;
	args: DirectiveArgs;
	body?: string | string[];
};

export type NoticeLine = NoticePart[] | NoticeDirective;

export type ReportNotice = CommandReport & { lines?: NoticeLine[] };

export type NoticeContent = string | NoticeLine[] | ReportNotice;

export const report_value = (value: string | number) =>
	value.toLocaleString('en-US');

export const plain_notice = (
	notice: NoticeContent,
): notice is string => typeof notice === 'string';

export function is_stat(
	row: ReportRow,
): row is ReportRow & { value: number } {
	return Number.isFinite(row.value) && row.share === undefined;
}

export function report_columns(
	report: CommandReport | undefined,
	measure: (label: string) => number,
) {
	let label = 0;
	let digits = 0;

	for (const section of report?.sections ?? []) {
		for (const row of section.rows ?? []) {
			if (!is_stat(row)) continue;
			label = Math.max(label, measure(row.label));
			digits = Math.max(digits, report_value(row.value).length);
		}
	}

	return { label, digits };
}

export const notice_box_id = 'command-notice';

export function notice_text(notice: NoticeContent): string {
	if (!plain_notice(notice) && !Array.isArray(notice)) {
		return [
			[notice.title, notice.summary].filter(Boolean).join(': '),
			notice.lines && notice_text(notice.lines),
			...notice.sections.flatMap(({ title, text, rows }) => [
				title,
				text,
				...(rows ?? []).flatMap(({ label, value, detail }) => [
					value === undefined
						? label
						: label + ': ' + report_value(value),
					detail,
				]),
			]),
			...(notice.actions ?? []).map(
				({ command, description }) => command + ': ' + description,
			),
		]
			.filter(Boolean)
			.join('\n');
	}

	return notice_parts(notice)
		.map((line) => {
			if (Array.isArray(line))
				return line.map((part) => part.text).join('');
			const { args, body, directive } = line;

			const label =
				args.summary ?? args.title ?? args.label ?? directive;

			if (directive === 'progress')
				return `${label}: ${args.value}/${args.max ?? 100}`;

			return [label, ...(Array.isArray(body) ? body : [body])]
				.filter(Boolean)
				.join('\n');
		})
		.join('\n');
}

export function notice_parts(notice: NoticeContent): NoticeLine[] {
	if (Array.isArray(notice)) return notice;

	if (!plain_notice(notice)) return notice.lines ?? [];

	return notice.split('\n').map((line) =>
		line.split(/(https?:\/\/[^\s]+)/).map((text, i) => ({
			text,
			href: i % 2 === 1 ? text : undefined,
		})),
	);
}
