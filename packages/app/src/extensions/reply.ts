import { reply_content, transcript_text } from '@svarness/core';
import type { ChatMessage, ViewRecord } from '@svarness/domain';
import type {
	ExtensionReply,
	ExtensionReplyPart,
} from '@svarness/domain/harness-api';
import { redact_text } from '@svarness/local';
import {
	redaction_snapshot,
	type Redact,
} from '@svarness/observability';

const default_redact = (text: string) => redact_text(text).text;

function view_part(
	view: ViewRecord,
	mask: Redact,
): ExtensionReplyPart {
	const name = mask(view.name);
	const template = mask(view.template);

	// Mask the JSON as a document (including sensitive field names), then
	// its decoded strings so JSON escaping cannot obscure a known value.
	try {
		const data = JSON.parse(
			mask(JSON.stringify(view.data)),
			(_, value) => (typeof value === 'string' ? mask(value) : value),
		);

		return {
			type: 'view',
			name,
			template,
			data,
			...(view.error && { error: mask(view.error) }),
		};
	} catch {
		return {
			type: 'view',
			name,
			template: '',
			data: null,
			error: 'View data unavailable after masking.',
		};
	}
}

/** Copy only display content. Never pass a live message or its tool context to the extension. */
export function extension_parts(
	message: ChatMessage,
	redact?: Redact,
) {
	if (message.role !== 'assistant' || !message.views?.length) return;

	const mask = redaction_snapshot(redact ?? default_redact);

	const parts = reply_content(message).map(
		(piece): ExtensionReplyPart =>
			piece.type === 'markdown'
				? { type: 'markdown', content: mask(piece.content) }
				: view_part(piece, mask),
	);

	return { parts };
}

export function extension_changes(
	message: ChatMessage,
	redact?: Redact,
) {
	if (message.role !== 'assistant' || !message.changes?.length)
		return;
	const mask = redaction_snapshot(redact ?? default_redact);

	// Keep the recorded strings, but don't mask whole files just to show a label.
	const changes = message.changes.map(
		({ path, status, before, after, omitted, error }) =>
			Object.freeze({
				path: mask(path),
				status,
				get before() {
					return before === null ? null : mask(before);
				},
				get after() {
					return mask(after);
				},
				...(omitted && { omitted }),
				...(error !== undefined && { error: mask(error) }),
			}),
	);

	return { changes: Object.freeze(changes) };
}

export function extension_reply(
	message: ChatMessage,
	redact?: Redact,
): ExtensionReply | undefined {
	if (message.role !== 'assistant') return;

	const mask = redaction_snapshot(redact ?? default_redact);

	const parts = extension_parts(message, mask)?.parts;

	return Object.freeze({
		text: mask(transcript_text(message)),
		...(parts && { parts: Object.freeze(parts) }),
		...extension_changes(message, mask),
	});
}
