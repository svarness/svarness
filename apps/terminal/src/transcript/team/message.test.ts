import type { ChatMessage } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { click_on, render_transcript } from '../test-transcript.ts';

const run = {
	cwd: '/work',
	status: 'done' as const,
	output: '',
	started_at: 1000,
	ended_at: 2000,
};

const result = 'model result instructions';
const question = 'model question instructions';

const messages: ChatMessage[] = [
	{
		role: 'user',
		text: result,
		delivery: [
			{
				length: result.length,
				commands: 2,
				display: {
					sender: 'fix-review-223',
					heading: 'Result from agent fix-review-223',
					body: 'Fixed the review.',
					changes: 1,
				},
			},
		],
		commands: [
			{ ...run, command: 'pnpm run lint', exit_code: 0 },
			{ ...run, command: 'pnpm run test', exit_code: 1 },
		],
	},
	{
		role: 'user',
		text: question,
		delivery: [
			{
				length: question.length,
				commands: 0,
				display: {
					sender: 'session-messaging-261',
					heading: 'Question from agent session-messaging-261 • m23',
					body: 'Should the mailbox be saved?',
					expanded: true,
				},
			},
		],
	},
	{ role: 'assistant', text: 'Thanks.' },
];

test('a team result is one collapsed row that a click opens; a question shows its text', async () => {
	await using ui = await render_transcript({
		width: 110,
		height: 30,
		messages,
	});

	const frame = await ui.frame('Result from agent fix-review-223');
	expect(frame).toContain(
		'› Result from agent fix-review-223: 2 commands run, 1 failed, 1 change',
	);
	expect(frame).not.toContain('model result instructions');
	expect(frame).not.toContain('Fixed the review.');
	expect(frame).toContain(
		'Question from agent session-messaging-261',
	);
	expect(frame).toContain('Should the mailbox be saved?');

	await click_on(ui, frame, 'Result from');
	const open = await ui.frame('Fixed the review.');
	expect(open).toContain('2 commands run, 1 failed');
	expect(open).not.toContain('pnpm run lint');
});

test.each([44, 110])(
	'agent questions and messages start open, fold separately and follow Ctrl+T at %i columns',
	async (width) => {
		const question_text = 'question model text';
		const note_text = 'note model text';

		await using ui = await render_transcript({
			width,
			messages: [
				{
					role: 'user',
					text: [question_text, note_text, 'My prompt'].join('\n\n'),
					delivery: [
						{
							length: question_text.length,
							commands: 0,
							display: {
								sender: 'workflows',
								heading: 'Question from agent workflows • m1',
								body: 'Which shape do you want?',
								expanded: true,
							},
						},
						{
							length: note_text.length,
							commands: 0,
							display: {
								sender: 'review',
								heading: 'Message from agent review',
								body: 'Ready for review.',
								expanded: true,
							},
						},
						{
							length: 'My prompt'.length,
							commands: 0,
							prompt: true,
						},
					],
				},
			],
		});

		const frame = await ui.frame('Which shape do you want?');
		expect(frame).toContain('⌄ Question from agent workflows • m1');
		await click_on(ui, frame, 'Question from');
		const folded = await ui.gone('Which shape do you want?');
		expect(folded).toContain('› Question from agent workflows • m1');
		expect(folded).toContain('Ready for review.');
		await click_on(ui, folded, 'Message from');
		await ui.gone('Ready for review.');

		ui.ctrl('t');
		expect(await ui.frame('Which shape do you want?')).toContain(
			'Ready for review.',
		);
		ui.ctrl('t');
		const closed = await ui.gone('Ready for review.');
		expect(closed).not.toContain('Which shape do you want?');
		expect(closed).toContain('My prompt');
	},
);
