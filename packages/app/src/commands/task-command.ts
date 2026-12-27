import type { Conversation } from '@svarness/core';
import { argument_choices, message } from './commands.ts';

export const task_completion = argument_choices([
	{
		id: 'start',
		label: 'start',
		description: 'Run a shell command in the background',
	},
	{
		id: 'wake',
		label: 'wake',
		description: 'Also ask the model to follow up when it finishes',
	},
]);

const action = /^(start|wake)\s+([\s\S]*)$/;

export const task_draft = (text: string) => {
	const prefix = /^\s*\/tasks\s+/.exec(text);

	return !!prefix && action.test(text.slice(prefix[0].length));
};

export function task_command(args: string, chat: Conversation) {
	if (!args) return { kind: 'tasks' } as const;
	const match = action.exec(args);

	if (!match?.[2])
		throw new Error(
			'Usage: /tasks, /tasks start <command> or /tasks wake <command>',
		);

	const task = chat.tasks.start({
		command: match[2],
		wake: match[1] === 'wake',
	});

	return message(
		`Started ${task.id} in the background. Open /tasks to inspect it.`,
	);
}
