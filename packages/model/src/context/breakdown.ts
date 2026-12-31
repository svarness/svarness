import type { Tool } from '@svarness/ai';
import {
	last_compaction,
	model_message,
	summary_text,
} from '@svarness/core';
import type {
	ChatMessage,
	ContextBreakdown,
	ContextPart,
} from '@svarness/domain';
import { locate_request, request_context } from '@svarness/domain';
import {
	prompt_sections,
	type PromptParts,
} from '../prompt/index.ts';
import {
	image_tokens,
	size_tokens,
	text_tokens,
} from '../token-estimates.ts';
import { round_tokens } from '../tool-rounds.ts';
import {
	file_block,
	skills_block,
	type AgentContext,
} from './agent/context.ts';

export type PromptSnapshot = {
	parts: PromptParts;
	tools: readonly Tool[];
	agent?: AgentContext;
};

const biggest_results = 3;

export function scale_parts(
	parts: readonly ContextPart[],
	total: number,
): ContextPart[] {
	const sum = parts.reduce((n, p) => n + p.tokens, 0);

	if (sum <= 0 || total <= 0) return [...parts];
	const scaled = parts.map((p) => (p.tokens * total) / sum);
	const out = scaled.map(Math.floor);
	let left = total - out.reduce((n, t) => n + t, 0);

	const order = scaled
		.map((t, i) => ({ i, lost: t - out[i] }))
		.sort((a, b) => b.lost - a.lost || a.i - b.i);

	for (const { i } of order) {
		if (left <= 0) break;
		out[i]++;
		left--;
	}

	return parts
		.flatMap((p, i) =>
			out[i] > 0 ? [{ label: p.label, tokens: out[i] }] : [],
		)
		.sort((a, b) => b.tokens - a.tokens);
}

export function static_parts(
	snapshot: PromptSnapshot,
): ContextPart[] {
	const { parts, tools, agent } = snapshot;

	const skills = agent ? skills_block(agent, parts.tools) : '';

	return [
		...prompt_sections(parts).map((s) => ({
			label: `System prompt: ${s.name}`,
			tokens: text_tokens(s.text),
		})),
		...(agent?.files ?? []).map((file) => ({
			label: `Project file: ${file.path}`,
			tokens: text_tokens(file_block(file)),
		})),
		{ label: 'Skills list', tokens: text_tokens(skills) },
		{
			label: `Tool definitions: ${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}`,
			tokens: tools.length ? text_tokens(JSON.stringify(tools)) : 0,
		},
	];
}

export function conversation_parts(
	messages: readonly ChatMessage[],
	at = locate_request(messages)?.index ?? -1,
	start = 0,
): ContextPart[] {
	if (at < start) return [];
	const turn = messages[at];

	const tools = turn.tool_context
		? []
		: (turn.telemetry?.tools ?? []);

	const earlier = messages.slice(start, at).map(model_message);
	const rounds = round_tokens(messages.slice(start, at + 1));

	const sum = (texts: readonly string[]) =>
		texts.reduce((n, t) => n + text_tokens(t), 0);

	const said = (role: ChatMessage['role']) =>
		earlier.flatMap((m) => (m.role === role ? [m.text] : []));

	const images = earlier.reduce(
		(n, m) => n + (m.images?.filter((i) => !i.omitted).length ?? 0),
		0,
	);

	const results = tools
		.map((t) => ({
			name: t.name,
			tokens: size_tokens(t.result_bytes),
		}))
		.concat(rounds.results)
		.sort((a, b) => b.tokens - a.tokens);

	const rest = results.slice(biggest_results);

	return [
		{
			label: 'Your messages',
			tokens: sum(said('user')),
		},
		{
			label: 'Replies',
			tokens:
				rounds.text +
				sum([
					...said('assistant'),
					...(tools.length ? [turn.text] : []),
				]),
		},
		{ label: 'Tool calls', tokens: rounds.calls },
		{ label: 'Thinking in tool rounds', tokens: rounds.thinking },
		{
			label: 'Thinking this turn',
			tokens: tools.length ? sum([turn.thinking?.text ?? '']) : 0,
		},
		{ label: 'Images', tokens: images * image_tokens },
		...results.slice(0, biggest_results).map((r) => ({
			label: `Tool result: ${r.name}`,
			tokens: r.tokens,
		})),
		{
			label: `Other tool results: ${rest.length}`,
			tokens: rest.reduce((n, r) => n + r.tokens, 0),
		},
	];
}

export function build_breakdown(
	snapshot: PromptSnapshot,
	messages: readonly ChatMessage[],
): ContextBreakdown | undefined {
	const latest = locate_request(messages);

	if (!latest) return undefined;
	const { request, index } = latest;
	const used = request_context(request);

	const cut = last_compaction(messages);

	const raw = [
		...static_parts(snapshot),
		...conversation_parts(messages, index, Math.max(0, cut)),
		{
			label: 'Compaction summary',
			tokens: cut < 0 ? 0 : text_tokens(summary_text(messages, cut)),
		},
	].filter((p) => p.tokens > 0);

	return {
		used,
		window: request.context_window,
		estimated: raw.reduce((n, p) => n + p.tokens, 0),
		parts: scale_parts(raw, used),
	};
}

export function create_context_view() {
	let last: PromptSnapshot | undefined;

	return {
		record(snapshot: PromptSnapshot) {
			last = snapshot;
		},
		breakdown: (messages: readonly ChatMessage[]) =>
			last && build_breakdown(last, messages),
	};
}
