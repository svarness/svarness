import { Conversation, error_text } from '@svarness/core';
import type { ChatModel, ReplyEvent } from '@svarness/domain';
import {
	codemode_sessions,
	create_command_runner,
	create_workspace_tools,
} from '@svarness/local';
import {
	observe_model,
	open_context,
	open_observability_database,
	type ObservabilityStore,
} from '@svarness/store';
import type { ModelSource } from './run.ts';

export type RequestReply = Extract<ReplyEvent, { type: 'request' }>;

export type TurnOptions = {
	signal?: AbortSignal;
	notice?: (text: string) => void;
	tools?: 'read' | 'edit' | 'full';
	on_round?: (round: readonly unknown[]) => string | undefined;
	rounds: number;
	timeout_ms: number;
	session_id: string;
	ordinal_offset?: number;
	store?: ObservabilityStore;
	workspace_label: string;
};

export type TurnResult = {
	reply: string;
	error?: string;
	requests: RequestReply[];
};

function recording(
	model: ChatModel,
	requests: RequestReply[],
	{ rounds, on_round, notice = console.error }: TurnOptions,
): ChatModel {
	return {
		reply: (input) => {
			let asked = 0;

			return model.reply({
				...input,
				on_round(round) {
					input.on_round?.(round);

					if (!on_round) return;

					try {
						const saved = on_round(round);

						if (saved) notice(`Saved checkpoint: ${saved}`);
					} catch (error) {
						notice(`Checkpoint not saved: ${error_text(error)}`);
					}
				},
				on_event: (event) => {
					if (event.type === 'request') requests.push(event);

					input.on_event(event);

					if (
						event.type === 'request' &&
						event.stop_reason === 'toolUse' &&
						++asked > rounds
					)
						throw new Error(
							'Tool round limit reached for this turn.',
						);
				},
			});
		},
		breakdown: (messages) => model.breakdown?.(messages),
	};
}

export async function headless_turn(
	dir: string,
	prompt: string,
	source: ModelSource,
	options: TurnOptions,
): Promise<TurnResult> {
	const { signal } = options;
	signal?.throwIfAborted();
	const requests: RequestReply[] = [];
	const tools = await create_workspace_tools(dir);
	signal?.throwIfAborted();

	// Share results between rounds of this conversation, never across attempts
	// or strategy roles (which can reuse the same observation session ID).
	const environment = codemode_sessions().environment(
		options.session_id,
	);

	tools.bind_codemode_environment(() => environment);
	using db = open_observability_database(':memory:');

	const context = open_context(db).store(
		options.workspace_label,
		options.session_id,
	);

	const conversation: Conversation = new Conversation({
		context: () => context,
		model: recording(
			observe_model(
				source.create(tools),
				{ observability: options.store },
				{
					workspace: options.workspace_label,
					ordinal_offset: options.ordinal_offset,
					session: () => options.session_id,
					messages: () => conversation.messages,
				},
			),
			requests,
			options,
		),
		writer: options.tools === 'read' ? undefined : tools.writer,
		shell:
			(options.tools ?? 'full') === 'full'
				? create_command_runner({ cwd: dir })
				: undefined,
	});

	let timed_out = false;
	const stop = () => conversation.stop();
	signal?.addEventListener('abort', stop, { once: true });

	const timer = setTimeout(() => {
		timed_out = true;
		stop();
	}, options.timeout_ms);

	try {
		signal?.throwIfAborted();
		await conversation.send(prompt);
		signal?.throwIfAborted();
		const error = timed_out ? 'Turn timed out.' : conversation.error;

		return {
			reply: conversation.messages.at(-1)?.text ?? '',
			requests,
			...(error !== undefined && { error }),
		};
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', stop);
		conversation.dispose();
	}
}
