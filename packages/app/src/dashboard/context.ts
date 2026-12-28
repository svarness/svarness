import type { Conversation } from '@svarness/core';
import {
	thinking_values,
	type DashboardContext,
	type SessionTrace,
} from '@svarness/domain';
import { clean_title } from '@svarness/history';
import {
	max_error_chars,
	prompt_preview_limit,
	redaction_snapshot,
} from '@svarness/observability';
import {
	context_consumption,
	context_gauge,
	last_request,
	request_context,
} from '@svarness/rules';
import type { SessionStores } from '../session/services.svelte.ts';

function retained_request(trace: SessionTrace) {
	const span = trace.prompts
		.flatMap((prompt) => prompt.runs)
		.filter((run) => run.reverted !== 'rewind')
		.flatMap((run) => run.spans)
		.findLast(
			(s) =>
				s.kind === 'request' && !s.failed && request_context(s) > 0,
		);

	return span?.ended_at === null ? undefined : span;
}

export function dashboard_context(
	chat: Pick<Conversation, 'messages'>,
	{ history, observability, session_model }: SessionStores,
	workspace: string,
	id: string,
	selected = id,
	loaded?: SessionTrace,
): DashboardContext | undefined {
	if (!observability) return;
	const current = selected === id;
	const live = current ? last_request(chat.messages) : undefined;

	const trace = live
		? undefined
		: (loaded ?? observability.trace(selected));

	const root = current ? workspace : trace?.workspace;

	if (!root) return;
	const title = history.title(root, selected);
	const request = live ?? (trace && retained_request(trace));

	let model = current ? session_model?.effective() : undefined;

	if (!model) {
		const saved = history.selection.load(root, selected);
		model =
			saved && session_model ? session_model.resolved(saved) : saved;
	}

	const { prompt, compaction } = current
		? {
				prompt: chat.messages.find((m) => m.role === 'user')?.text,
				compaction: chat.messages.findLast((m) => m.compaction)
					?.compaction,
			}
		: history.prompt_context(root, selected);

	const { used, window, timestamp, estimated } = context_consumption(
		request,
		compaction,
	);

	try {
		const redact = redaction_snapshot(observability.redact);

		const label = (value?: string | null) =>
			value ? redact(value).slice(0, max_error_chars) : undefined;

		const masked = prompt && redact(prompt);

		const name =
			title && title.source !== 'derived'
				? redact(title.title)
				: masked;

		return {
			workspace: redact(root).slice(0, max_error_chars),
			title: name ? clean_title(name) : undefined,
			provider: label(model?.provider || request?.provider),
			model: label(model?.model || request?.model),
			reasoning: thinking_values.find(
				(level) => level === model?.thinking,
			),
			prompt: masked?.slice(0, prompt_preview_limit),
			system_preview: observability.prompt_preview(selected),
			truncated: !!masked && masked.length > prompt_preview_limit,
			used,
			window,
			percent:
				window && used !== undefined
					? context_gauge(used, window, 10).percent
					: undefined,
			timestamp,
			estimated,
		};
	} catch {
		return undefined;
	}
}
