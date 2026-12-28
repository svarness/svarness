import {
	content_text,
	uuidv7,
	type Api,
	type AssistantMessage,
	type Model,
} from '@svarness/ai';
import { last_compaction } from '@svarness/core';
import type {
	CompactionPlan,
	CompactionPlanInput,
	SummarizeInput,
} from '@svarness/domain';
import type { ModelAccess } from './access/index.ts';
import { summary_context } from './prompt/summary.ts';
import { replay, replay_message } from './protocol.ts';
import {
	failed_request,
	finished_request,
} from './request/events.ts';
import { content_tokens, text_tokens } from './token-estimates.ts';

const any_model = {
	api: 'unknown',
	provider: 'unknown',
	id: 'unknown',
};

export function compaction_plan({
	messages,
	settings,
	used,
	window,
	keep_from = messages.length,
	force,
}: CompactionPlanInput): CompactionPlan | undefined {
	const reserve = settings.reserve_tokens ?? 16_384;
	const keep = settings.keep_recent_tokens ?? 20_000;

	if (
		!force &&
		(!settings.enabled ||
			!used ||
			!window ||
			used <= window - reserve)
	)
		return undefined;

	const from = Math.max(0, last_compaction(messages));
	let total = text_tokens(messages[from]?.compaction?.summary ?? '');
	let turn = { at: from, tokens_removed: total };
	let request = 0;
	const cuts = [];

	for (let at = from; at < messages.length; at++) {
		if (messages[at].role === 'user')
			turn = { at, tokens_removed: total };

		const parts = replay_message(messages[at], any_model);

		for (const [index, part] of parts.entries()) {
			const start = total;
			total += content_tokens(part.content);

			if (part.role === 'user') request = total - start;

			// Replay can append plain text (including widget notes) after
			// the results. Count it, but never split off the last round.
			if (
				turn.at > keep_from ||
				part.role === 'toolResult' ||
				(index &&
					index === messages[at].tool_context?.messages.length)
			)
				continue;

			// As in Pi, a long turn is cut before one of its tool rounds. Its
			// request stays.
			cuts.push({
				end: total,
				plan:
					index && at === turn.at + 1
						? {
								at: turn.at,
								tokens_removed: start - request,
								split: index,
							}
						: turn,
			});
		}
	}

	const boundary = total - Math.max(1, keep);
	const cut = cuts.find(({ end }) => end > boundary) ?? cuts.at(-1);

	if (!cut || (cut.plan.at <= from && !('split' in cut.plan)))
		return undefined;

	return { from, ...cut.plan, tokens_before: used ?? total };
}

export async function summarize_turns(
	models: Pick<ModelAccess, 'stream'>,
	chosen: Model<Api>,
	{ messages, previous, focus, signal, record }: SummarizeInput,
): Promise<{ summary: string; tokens: number }> {
	const started_at = Date.now();
	let reply: AssistantMessage;

	try {
		const context = summary_context(
			replay(messages, chosen),
			previous,
			focus,
		);

		reply = await models
			.stream(chosen, context, {
				signal,
				cacheRetention: 'none',
				sessionId: uuidv7(),
			})
			.result();

		signal.throwIfAborted();

		if (
			reply.stopReason !== 'stop' ||
			reply.content.some((block) => block.type === 'toolCall')
		)
			throw new Error('Incomplete summary.');
	} catch {
		const { type: _, ...failed } = failed_request(
			started_at,
			signal.aborted,
		);

		record?.(failed);
		signal.throwIfAborted();

		throw new Error(
			'The summary request failed. Check your connection, login, model access and quota.',
		);
	}

	const { type: _, ...finished } = finished_request(
		{
			...reply,
			provider: chosen.provider,
			model: chosen.id,
			context_window: chosen.contextWindow,
		},
		started_at,
	);

	record?.(finished);
	const summary = content_text(reply.content).trim();

	if (!summary) throw new Error('The model wrote an empty summary.');

	return { summary, tokens: text_tokens(summary) };
}
