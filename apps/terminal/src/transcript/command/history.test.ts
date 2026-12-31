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

const report: ChatMessage[] = [
	{
		role: 'user',
		text: '[Team message m1: a result from agent "a".]\nFindings: two bugs.',
		commands: [
			{ ...run, command: 'pnpm run lint', exit_code: 0 },
			{ ...run, command: 'pnpm run test', exit_code: 1 },
		],
	},
	{ role: 'assistant', text: 'Thanks.' },
];

test("a teammate's report shows its text and one collapsed command row that a click opens", async () => {
	await using ui = await render_transcript({
		width: 84,
		height: 30,
		messages: report,
	});

	const frame = await ui.frame('2 commands run');

	expect(frame).toContain('Findings: two bugs.');
	expect(frame).toContain('2 commands run, 1 failed');
	expect(frame).not.toContain('::command');
	expect(frame).not.toContain('pnpm run lint');

	await click_on(ui, frame, '2 commands');
	const open = await ui.frame('pnpm run test - exit 1');
	expect(open).toContain('pnpm run lint - exit 0');
	expect(open).not.toContain('::command');
});
