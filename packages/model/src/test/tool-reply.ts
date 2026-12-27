import {
	type AssistantMessage,
	type Context,
	type ToolCall,
} from '@svarness/ai';
import {
	scripted_assistant_message,
	scripted_tool_call,
} from '@svarness/ai/testing';
import type {
	ReplyEvent,
	ReplyInput,
	WorkspaceTools,
} from '@svarness/domain';
import type { AgentContext } from '../context/agent/context.ts';
import { bind_model, type ContextFor } from '../protocol.ts';

export const model_info = {
	api: 'openai-responses',
	provider: 'openai',
	id: 'test',
} as const;

export function assistant_message(
	content: string | ToolCall[],
	timestamp = 0,
): AssistantMessage {
	return {
		...scripted_assistant_message(content, {
			timestamp,
			stopReason:
				Array.isArray(content) && content.length ? 'toolUse' : 'stop',
		}),
		api: model_info.api,
		provider: model_info.provider,
		model: model_info.id,
	};
}

export function tool_call(
	id: string,
	name: string,
	args: ToolCall['arguments'],
) {
	return scripted_tool_call(name, args, { id });
}

type ToolReplyOptions = Partial<Omit<ReplyInput, 'on_event'>> & {
	calls?: ToolCall[];
	tools?: WorkspaceTools;
	capabilities?: string;
	agent?: () => AgentContext;
	model?: Parameters<ContextFor>[0];
	usage?: AssistantMessage['usage'];
};

export async function tool_reply(
	text: string,
	{
		calls,
		tools,
		capabilities,
		agent,
		model = model_info,
		usage,
		...input
	}: ToolReplyOptions,
) {
	const requests: Context[] = [];
	const events: ReplyEvent[] = [];

	const chat = bind_model(
		async (build) => {
			requests.push(build(model));

			const round =
				requests.length === 1 && calls?.length ? calls : text;

			const reply = assistant_message(round);

			if (usage) reply.usage = usage;

			return reply;
		},
		tools,
		capabilities,
		undefined,
		agent,
	);

	await chat.reply({
		messages: [],
		signal: new AbortController().signal,
		on_event: (event) => events.push(event),
		...input,
	});

	const tool_results = (requests[1]?.messages ?? []).filter(
		(m) => m.role === 'toolResult',
	);

	const results = tool_results.map(
		(m) =>
			[
				m.isError,
				m.content[0].type === 'text' ? m.content[0].text : '',
			] as const,
	);

	return { requests, events, results, tool_results };
}
