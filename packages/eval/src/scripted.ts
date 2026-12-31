import { bind_model, type ModelReply } from '@svarness/model';
import type { ModelSource } from './run.ts';

export * from './test/repo.ts';

type Block = ModelReply['content'][number];

export type ScriptStep =
	| { type: 'text'; text: string }
	| { type: 'calls'; calls: readonly Block[] }
	| { type: 'throw' };

export const done: ScriptStep = { type: 'text', text: 'Done.' };

const scripted_usage: ModelReply['usage'] = {
	input: 100,
	output: 10,
	cacheRead: 3,
	cacheWrite: 1,
	totalTokens: 114,
	cost: {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		total: 0.01,
	},
};

function scripted_reply(step: ScriptStep): ModelReply {
	if (step.type === 'throw') throw new Error('provider down');

	return {
		role: 'assistant',
		api: 'openai-responses',
		provider: 'scripted',
		model: 'script',
		content:
			step.type === 'text'
				? [{ type: 'text', text: step.text }]
				: [...step.calls],
		stopReason: step.type === 'text' ? 'stop' : 'toolUse',
		timestamp: 0,
		usage: scripted_usage,
	};
}

export function write_call(
	id: string,
	path: string,
	contents: string,
): Block {
	return {
		type: 'toolCall',
		id,
		name: 'write_file',
		arguments: { path, contents },
	};
}

export function writes(...files: [string, string][]): ScriptStep {
	return {
		type: 'calls',
		calls: files.map(([path, contents], i) =>
			write_call(`call-${i}`, path, contents),
		),
	};
}

export function scripted_source(
	name: string,
	steps: readonly ScriptStep[],
): ModelSource {
	return {
		name,
		create: (tools) => {
			let next = 0;

			return bind_model(async (_context, _signal, on_text) => {
				const reply = scripted_reply(steps[next++]);

				for (const block of reply.content)
					if (block.type === 'text') on_text?.(block.text);

				return reply;
			}, tools);
		},
	};
}
