import type { CommandRun, MessageDisplay } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { queue_rows } from './queue.ts';
import {
	team_message_changes,
	team_message_title,
	user_message_parts,
} from './team-message.ts';

const measure = (text: string) => text.length;

const run: CommandRun = {
	command: 'lint',
	cwd: '.',
	status: 'done',
	exit_code: 0,
	output: '',
};

test('team_message_title uses heading or default sender and clips previews', () => {
	const result: MessageDisplay = {
		sender: 'fix-review-223',
		heading: 'Result from agent fix-review-223',
		body: 'Done.',
		changes: 1,
	};

	expect(team_message_title(result, measure)).toBe(
		'Result from agent fix-review-223',
	);
	expect(team_message_changes(result)).toBe('1 change');
	expect(team_message_changes({ ...result, changes: 2 })).toBe(
		'2 changes',
	);
	expect(team_message_changes({ ...result, changes: 0 })).toBe('');

	expect(
		team_message_title({ sender: 'ana', body: 'Hello' }, measure),
	).toBe('Message from ana');

	expect(
		team_message_title(
			{
				sender: 'system',
				heading: 'From the system',
				body: 'agents/observability-250 was merged\nrest',
				preview: true,
			},
			measure,
		),
	).toBe('From the system: agents/observability-250 was merged');

	expect(
		team_message_title(
			{
				sender: 'coordinator',
				heading: 'From the coordinator',
				body: 'x'.repeat(200),
				preview: true,
			},
			measure,
			20,
		),
	).toBe(`From the coordinator: ${'x'.repeat(19)}…`);

	expect(
		team_message_title(
			{ sender: 'system', body: '  \nrest', preview: true },
			measure,
		),
	).toBe('Message from system');
});

test('user_message_parts splits mixed deliveries and slices commands per part', () => {
	const display: MessageDisplay = {
		sender: 'ana',
		body: 'Ready.',
		heading: 'Result from agent ana',
	};

	const parts = user_message_parts({
		text: 'model mail\n\nplain mail\n\nmy prompt',
		commands: [run],
		delivery: [
			{ length: 'model mail'.length, commands: 1, display },
			{ length: 'plain mail'.length, commands: 0, prompt: false },
			{ length: 'my prompt'.length, commands: 0, prompt: true },
		],
	});

	expect(parts).toEqual([
		{ text: 'model mail', team: display, commands: [run] },
		{ text: 'plain mail', team: undefined, commands: [] },
		{ text: 'my prompt', team: undefined, commands: [] },
	]);

	expect(user_message_parts({ text: 'plain prompt' })).toEqual([
		{ text: 'plain prompt', commands: undefined },
	]);
});

test('queue_rows formats displayed mail and marks only prompts recallable', () => {
	const rows = queue_rows([
		{
			id: 1,
			text: 'raw instructions',
			images: [],
			kind: 'steer',
			delivery: {
				display: { sender: 'ana', body: 'Line 1\nLine 2' },
			},
		},
		{
			id: 2,
			text: 'plain notice',
			images: [],
			kind: 'steer',
			delivery: { prompt: false },
		},
		{
			id: 3,
			text: 'my prompt',
			images: [],
			kind: 'message',
		},
	]);

	expect(rows).toEqual([
		{
			id: 1,
			recallable: false,
			text: 'ana: Line 1 Line 2',
			images: 0,
			kind: 'steer',
		},
		{
			id: 2,
			recallable: false,
			text: 'plain notice',
			images: 0,
			kind: 'steer',
		},
		{
			id: 3,
			recallable: true,
			text: 'my prompt',
			images: 0,
			kind: 'message',
		},
	]);
});
