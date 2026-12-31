import type { ChatMessage } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { click_on, render_transcript } from './test-transcript.ts';

const compacted: ChatMessage[] = [
	{ role: 'user', text: 'first question' },
	{ role: 'assistant', text: 'first answer' },
	{
		role: 'user',
		text: 'second question',
		compaction: {
			summary: '## Goal\nSpeed up the query.',
			turns: 1,
			tokens_before: 84_000,
			tokens_after: 9000,
			created_at: 1,
			files: [],
			skills: [],
			widgets: [],
		},
	},
	{ role: 'assistant', text: 'second answer' },
];

test('the compaction card sits above the kept turn and a click opens the summary', async () => {
	await using ui = await render_transcript({
		width: 84,
		height: 30,
		messages: compacted,
	});

	const frame = await ui.frame('Compacted 1 turn');

	const lines = frame.split('\n');

	const card = lines.findIndex((l) => l.includes('Compacted 1 turn'));

	expect(lines[card]).toContain(
		'› Compacted 1 turn: 84k → 9.0k tokens',
	);
	expect(card).toBeGreaterThan(
		lines.findIndex((l) => l.includes('first answer')),
	);
	expect(card).toBeLessThan(
		lines.findIndex((l) => l.includes('second question')),
	);
	expect(frame).not.toContain('Speed up the query.');

	await click_on(ui, frame, 'Compacted');
	const open = await ui.frame('Speed up the query.');
	expect(open).toContain('⌄ Compacted 1 turn');
});
