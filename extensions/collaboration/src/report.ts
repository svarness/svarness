import { required_text, text, text_field } from './room/tool.ts';
import type { PlanChange, RoomPost } from './types.ts';

const check_results = ['passed', 'failed', 'not_run'] as const;

export const report_fields = {
	files: {
		type: 'array',
		items: text,
		description:
			'Optional paths changed for this task and safe to share. Omit unrelated or unattributed changes.',
	},
	checks: {
		type: 'array',
		description:
			'Optional check names and reported outcomes. No command output, private inputs or credentials.',
		items: {
			type: 'object',
			properties: {
				name: text_field('Short check name.'),
				result: { type: 'string', enum: check_results },
			},
			required: ['name', 'result'],
		},
	},
} as const;

export type ReportArguments = {
	summary: string;
	evidence?: string;
	files?: string[];
	checks?: { name: string; result: (typeof check_results)[number] }[];
};

export function shared_report(
	args: ReportArguments,
	report: NonNullable<PlanChange['report']>,
) {
	const lines = [args.summary.trim()];

	if (report === 'verified' || args.evidence !== undefined)
		lines.push(
			'Evidence: ' + required_text(args.evidence, 'evidence'),
		);

	// The channel store masks post text, not metadata. Keep only availability flags there.
	const shared: NonNullable<PlanChange['shared']> = [];

	if (args.files?.length) {
		shared.push('files');
		lines.push(
			'Reported files:',
			...args.files.map((file) => '- ' + file.trim()),
		);
	}

	if (args.checks?.length) {
		shared.push('checks');
		lines.push(
			'Reported checks:',
			...args.checks.map(
				({ name, result }) =>
					`- ${result.replace('_', ' ')}: ${name.trim()}`,
			),
		);
	}

	return {
		text: lines.join('\n'),
		shared: shared.length ? shared : undefined,
	};
}

export function shared_report_detail(post: RoomPost) {
	if (!post.metadata?.report) return post.text;
	const { shared } = post.metadata;

	return [
		post.text,
		!shared?.includes('files') && 'File list unavailable',
		!shared?.includes('checks') && 'Check results unavailable',
	]
		.filter(Boolean)
		.join('\n');
}
