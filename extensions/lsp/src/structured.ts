import type { ExtensionJsonObject } from 'svarness';
import {
	check_statuses,
	diagnostic_counts,
	type FileCheck,
} from './diagnostics.ts';
import { severity_name, severity_names } from './format.ts';
import type { Diagnostic } from './protocol.ts';

/** One diagnostic, counted from 1 as the text is. */
function diagnostic_data(
	diagnostic: Diagnostic,
): ExtensionJsonObject {
	const { start, end } = diagnostic.range;

	return {
		severity: severity_name(diagnostic.severity),
		message: diagnostic.message,
		line: start.line + 1,
		character: start.character + 1,
		end_line: end.line + 1,
		end_character: end.character + 1,
		...(diagnostic.source ? { source: diagnostic.source } : {}),
		...(diagnostic.code == null ? {} : { code: diagnostic.code }),
	};
}

/** What each file's check found, plus the totals the summary line counts. */
export function diagnostics_data(
	checks: readonly FileCheck[],
): ExtensionJsonObject {
	const counts = diagnostic_counts(checks);

	return {
		files: checks.map((check) => ({
			file: check.file,
			status: check.status,
			server: check.server ?? null,
			wait_ms: check.wait_ms,
			diagnostics: (check.diagnostics ?? []).map(diagnostic_data),
			...(check.unavailable
				? { unavailable: check.unavailable }
				: {}),
		})),
		counts: { ...counts },
		complete: counts.failed === 0 && counts.incomplete === 0,
	};
}

export const diagnostics_output_schema = {
	type: 'object',
	description:
		'One entry per checked file, with the language server results, and the totals.',
	properties: {
		files: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					file: {
						type: 'string',
						description: 'Absolute path, as resolved.',
					},
					status: {
						type: 'string',
						enum: check_statuses,
						description:
							'clean: the server sent an empty list. incomplete: nothing arrived within wait_ms, which is not a pass. failed: the file was not checked.',
					},
					server: {
						type: ['string', 'null'],
						description:
							'The language server id that answered, or null when no server handles the file.',
					},
					wait_ms: {
						type: 'number',
						description: 'Most ms this file waited for its server.',
					},
					diagnostics: {
						type: 'array',
						items: {
							type: 'object',
							properties: {
								severity: {
									type: 'string',
									enum: severity_names,
								},
								message: { type: 'string' },
								line: {
									type: 'number',
									description: 'Starting at 1.',
								},
								character: {
									type: 'number',
									description: 'Starting at 1.',
								},
								end_line: { type: 'number' },
								end_character: { type: 'number' },
								source: {
									type: 'string',
									description:
										'The tool or server that reported it, when sent.',
								},
								code: {
									type: ['string', 'number'],
									description: "The server's own code, when sent.",
								},
							},
							required: [
								'severity',
								'message',
								'line',
								'character',
								'end_line',
								'end_character',
							],
						},
					},
					unavailable: {
						type: 'string',
						description:
							'Why the server could not answer, when it failed.',
					},
				},
				required: [
					'file',
					'status',
					'server',
					'wait_ms',
					'diagnostics',
				],
			},
		},
		counts: {
			type: 'object',
			properties: {
				files: { type: 'number' },
				found: { type: 'number' },
				clean: { type: 'number' },
				failed: { type: 'number' },
				incomplete: { type: 'number' },
			},
			required: ['files', 'found', 'clean', 'failed', 'incomplete'],
		},
		complete: {
			type: 'boolean',
			description:
				'False when any file was incomplete or failed, so the result is not a pass.',
		},
	},
	required: ['files', 'counts', 'complete'],
} as const satisfies ExtensionJsonObject;
