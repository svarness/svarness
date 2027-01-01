import type { ChatMessage, ReplyInput } from '@svarness/domain';
import { run_change } from '../change/run.ts';
import type { AttachedTurn } from '../compaction.ts';
import type { ConversationOptions } from '../conversation-options.ts';
import type { Conversation } from '../conversation.svelte.ts';
import { reply_tools } from '../extra-tools.ts';
import { widget_marker } from '../markers.ts';
import { record_round } from '../steering.ts';
import { view_port } from '../view-run.ts';
import { widget_port } from '../widget-port.ts';
import { record_reply_event } from './telemetry.ts';

function checkpoint(reply: ChatMessage) {
	const { text, thinking } = reply;
	const widgets = reply.widgets?.length ?? 0;
	const thought = thinking?.text ?? '';
	const blocks = thinking?.blocks?.length ?? 0;

	return () => {
		reply.text = text;

		// A watch started by the user during the request stays live.
		for (const widget of reply.widgets?.slice(widgets) ?? [])
			reply.text += widget_marker(widget.id);

		if (thinking) {
			thinking.text = thought;
			thinking.blocks?.splice(blocks);
		}
	};
}

export function reply_ports(
	chat: Conversation,
	options: ConversationOptions,
	at: () => ChatMessage,
	live: () => boolean,
	turn_signal: AbortSignal,
	{
		attached,
		on_request,
	}: { attached?: AttachedTurn; on_request?: () => void } = {},
) {
	const { writer, shell, views, extra_tools } = options;

	return {
		checkpoint: () => checkpoint(at()),
		transform() {
			const transform = options.message_transform?.();

			if (!transform) return;
			// Steering appends a new pair. Bind this stream to its own user.
			const owner = chat.messages.at(-2)!;

			const model_text =
				owner === attached?.owner
					? attached.attachment.model_text
					: undefined;

			const stream = Object.freeze({});
			let user = owner.text;

			return (assistant, final) => {
				if (!live() || turn_signal.aborted) return assistant;

				const next = transform({
					stream,
					user,
					model_text,
					assistant,
					final,
				});

				user = next?.user ?? user;

				// Discarded requests must not change the prompt on retry.
				if (final) owner.text = user;

				return next?.assistant ?? assistant;
			};
		},
		on_round: (round) => live() && record_round(at(), round),
		on_event: (event) => {
			if (!live()) return;
			record_reply_event(chat, at(), event);

			if (event.type === 'request') on_request?.();
		},
		context: options.context?.(),
		classify: options.model.classifier?.(turn_signal, on_request),
		hooks: options.hooks?.(),
		on_change: writer
			? (request, signal = turn_signal) =>
					run_change({ writer, reply: at(), request, signal })
			: undefined,
		on_command: shell
			? (request, signal = turn_signal) =>
					chat.tasks.run({ reply: at(), request, signal })
			: undefined,
		on_task: shell
			? (request, signal) => chat.run_task(request, signal, at())
			: undefined,
		widgets: chat.sources.length
			? widget_port(chat, live)
			: undefined,
		views: views
			? view_port(views, at, live, turn_signal)
			: undefined,
		recall: options.recall,
		extra_tools: reply_tools(extra_tools?.() ?? [], at, live),
	} satisfies Partial<ReplyInput>;
}
