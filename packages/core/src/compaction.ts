import type {
	ChatMessage,
	ChatModel,
	Compaction,
	CompactionPlan,
	CompactionSettings,
	ReplyInput,
	RequestMessage,
	TurnAttachment,
} from '@svarness/domain';
import { context_meter, last_request } from '@svarness/domain';
import { loaded_skills } from './markers.ts';
import type { SideRequests } from './side-requests.ts';
import { transcript_text, widget_label } from './transcript.ts';
import { build_turns } from './turns.ts';

export const last_compaction = (messages: readonly ChatMessage[]) =>
	messages.findLastIndex((m) => m.compaction);

function reverted_since(
	messages: readonly ChatMessage[],
	at: number,
	files: readonly string[],
) {
	const latest = new Map<string, string>();

	for (const change of messages
		.slice(0, at)
		.flatMap((m) => m.changes ?? []))
		latest.set(change.path, change.status);

	return files.filter((path) => latest.get(path) === 'reverted');
}

const listed = (label: string, items: readonly string[]) =>
	items.length ? [`${label}: ${items.join(', ')}`] : [];

export function summary_text(
	messages: readonly ChatMessage[],
	at: number,
): string {
	const c = messages[at].compaction!;
	const turns = `the ${c.turns} earlier ${c.turns === 1 ? 'turn' : 'turns'}`;

	const covered = [
		(c.turns || !c.split) && turns,
		c.split &&
			'the first tool calls for the next message, which are left out below',
	]
		.filter(Boolean)
		.join(' and ');

	return [
		`The conversation before this point was compacted. Summary of ${covered}:`,
		`<summary>\n${c.summary.trim()}\n</summary>`,
		...listed('Files edited in those turns', c.files),
		...listed(
			'Changes the user reverted since',
			reverted_since(messages, at, c.files),
		),
		...listed('Skills read', c.skills),
		...listed('Pinned widgets (read_widget reads them)', c.widgets),
	].join('\n\n');
}

export type AttachedTurn = {
	owner: ChatMessage;
	attachment: TurnAttachment;
};

export function sent_messages(
	messages: readonly ChatMessage[],
	attached?: AttachedTurn,
): RequestMessage[] {
	const at = last_compaction(messages);

	const sent = messages.slice(Math.max(0, at)).map((message) => {
		const copy: RequestMessage = model_message(message);

		if (message === attached?.owner) {
			copy.attachment = attached.attachment;
			copy.text = attached.attachment.model_text ?? copy.text;
		}

		return copy;
	});

	if (at >= 0)
		sent.unshift({ role: 'user', text: summary_text(messages, at) });

	return sent;
}

export function model_message(message: ChatMessage): ChatMessage {
	const { role, images, compaction, tool_context } = message;

	const text_end = tool_context?.text_end ?? 0;
	const replayed = message.text.slice(0, text_end);

	const text = tool_context
		? message.text.slice(text_end).replace(/^\n\n/, '')
		: message.text;

	return {
		role,
		text:
			message.skill?.prompt ??
			transcript_text({ ...message, text }, replayed),
		...(tool_context && { tool_context }),
		...(images?.length && { images }),
		...(compaction && { compaction }),
	};
}

export function plan_compaction(
	messages: readonly ChatMessage[],
	model: ChatModel,
	{
		settings = { enabled: false },
		force,
		added = 0,
		keep_from,
	}: {
		settings?: CompactionSettings;
		force: boolean;
		added?: number;
		keep_from?: number;
	},
): CompactionPlan | undefined {
	if (force && !(model.plan_compaction && model.summarize))
		throw new Error('This model cannot compact the conversation.');
	const meter = context_meter(messages);

	return model.plan_compaction?.({
		messages: messages.map(model_message),
		settings,
		used: meter && meter.used + added,
		window: meter?.window,
		keep_from,
		force,
	});
}

export type CompactRun = {
	messages: readonly ChatMessage[];
	plan: CompactionPlan;
	side: Pick<SideRequests, 'summarize'>;
	focus?: string;
	pinned: readonly {
		id: number;
		source: string;
		args: Record<string, string>;
	}[];
	signal: AbortSignal;
};

const rounds = (
	{ tool_context }: ChatMessage,
	start: number,
	end?: number,
) => ({
	text_end: tool_context?.text_end ?? 0,
	messages: tool_context?.messages.slice(start, end) ?? [],
});

export async function write_compaction({
	messages,
	plan,
	side,
	focus,
	pinned,
	signal,
}: CompactRun): Promise<Compaction> {
	const { from, at, split } = plan;
	const turns = build_turns(messages.slice(0, at));
	const covered = messages.slice(0, split ? at + 2 : at);

	const summarised = split
		? covered.with(at + 1, {
				role: 'assistant',
				text: '',
				tool_context: rounds(messages[at + 1], 0, split),
			})
		: covered;

	const { summary, tokens } = await side.summarize({
		messages: summarised.slice(from).map(model_message),
		previous: messages[plan.from]?.compaction?.summary,
		focus,
		signal,
	});

	return {
		summary,
		turns: turns.length,
		tokens_before: plan.tokens_before,
		tokens_after: Math.max(
			0,
			plan.tokens_before - plan.tokens_removed + tokens,
		),
		created_at: Date.now(),
		files: [...new Set(build_turns(covered).flatMap((t) => t.files))],
		skills: loaded_skills(covered),
		widgets: pinned.map((w) => `#${w.id} ${widget_label(w)}`),
		...(split && { split: true }),
		...(focus && { focus }),
	};
}

export function apply_compaction(
	messages: ChatMessage[],
	{ from, at, split }: CompactionPlan,
	compaction: Compaction,
) {
	messages[at].compaction = compaction;

	for (let i = from; i < at; i++) delete messages[i].tool_context;

	if (!split) return;
	const reply = messages[at + 1];
	reply.tool_context = rounds(reply, split);

	// Image reads point at their result by position.
	for (const read of reply.reads ?? [])
		if ('result' in read) read.result -= split;
}

export function once_per_request() {
	let checked = '';

	return (
		messages: readonly ChatMessage[],
		settings?: CompactionSettings,
	) => {
		const request = last_request(messages);

		const key = request
			? `${messages.length}:${request.ended_at}`
			: '';

		if (!settings?.enabled || !key || key === checked) return false;
		checked = key;

		return true;
	};
}

/** Compacts inside a turn, before its next request, as Pi does. */
export function turn_compactor(
	due: (added?: number) => CompactionPlan | undefined,
	compact: (
		plan: CompactionPlan,
	) => Promise<readonly RequestMessage[]>,
	signal: AbortSignal,
): NonNullable<ReplyInput['compact']> {
	// One summary, whether or not it helps, until the turn is back under
	// the threshold. A request that does not fit always gets one.
	let tried = false;

	return async (added) => {
		const plan = due(added);
		const again = tried && added !== undefined;
		tried = !!plan;

		if (!plan || again) return undefined;

		try {
			return await compact(plan);
		} catch {
			signal.throwIfAborted();

			return undefined;
		}
	};
}
