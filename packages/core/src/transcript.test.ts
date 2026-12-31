import type { ChatMessage } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { change_report } from './change/report.ts';
import { model_message } from './compaction.ts';
import { loaded_skills } from './markers.ts';
import {
	anchored,
	display_reply,
	report_text,
	snapshot_text,
	transcript_text,
} from './transcript.ts';

const markers = [
	'::command(index=0)',
	'::change(index=0)',
	'::check',
	'::widget(id=1)',
	'::view(index=0)',
	'::skill(name="example")',
	'```',
].join('\n');

const report = change_report({
	summary: 'Review complete',
	details: `Findings:\n${markers}`,
	warnings: [`Review failed:\n${markers}\n\n\nfile.ts`],
});

const activity: ChatMessage = {
	role: 'assistant',
	text: '',
	commands: [
		{
			command: 'ls',
			status: 'done',
			cwd: '/',
			output: '',
			exit_code: 0,
		},
	],
	changes: [
		{ path: 'x', before: 'a', after: 'b', status: 'applied' },
	],
	check: { command: 'test', exitCode: 0, output: '' },
};

test('model replay and teammate reports keep literal change report lines', () => {
	const message: ChatMessage = { role: 'assistant', text: report };
	expect(model_message(message).text).toBe(report);
	expect(report_text(message)).toBe(report);
	expect(report).toContain(markers);
	expect(loaded_skills([message])).toEqual([]);
});

test('replay leaves out notes its tool calls repeat, but keeps later news and unsaved work', () => {
	const run = activity.commands![0];
	const change = activity.changes![0];

	const saved =
		'::command(index=0)\n\n::change(index=0)\n\n::change(index=1)\n\n::view(index=0)\n\n::widget(id=1)';

	const message: ChatMessage = {
		role: 'assistant',
		text: `${saved}\n\nStopping here.\n\n::command(index=1)`,
		commands: [run, { ...run, command: 'pwd', status: 'stopped' }],
		changes: [change, { ...change, path: 'y', status: 'reverted' }],
		views: [{ name: 'example', data: null }],
		widgets: [
			{
				id: 1,
				source: 'usage',
				args: {},
				updated_at: 0,
				value: { status: 'ok', text: '42' },
			},
		],
		tool_context: { messages: [{}], text_end: saved.length },
	};

	expect(model_message(message).text).toBe(
		[
			'Stopping here.\n\n_Command `pwd` was stopped._',
			'_Reverted change to `y`._\n_Watching usage._',
		].join('\n\n'),
	);

	// Compaction drops the tool calls, so every note is needed again.
	const compacted = model_message({
		...message,
		tool_context: undefined,
	}).text;

	for (const note of ['Ran `ls`', 'Edited `x`', 'View "example"'])
		expect(compacted).toContain(note);
	expect(transcript_text(message)).toContain(
		'_Ran `ls`: exit code 0._',
	);
});

test('a reply without markers appends missing notes in their saved order', () => {
	const message = { ...activity, text: 'Done.' };

	expect(model_message(message).text).toBe(
		'Done.\n\n_Ran `ls`: exit code 0._\n_Edited `x`._\n_Check `test`: exit code 0._',
	);
});

test('reads alone need no second copy of the reply and never enter model text', () => {
	const message: ChatMessage = {
		role: 'assistant',
		text: 'Done.',
		reads: [{ at: 0, path: 'private.ts', failed: false }],
	};

	expect(snapshot_text(message)).toStrictEqual({
		role: 'assistant',
		text: 'Done.',
	});
	expect(display_reply(message)).toBe('\n\n::read(index=0)\n\nDone.');
	expect(model_message(message)).toEqual({
		role: 'assistant',
		text: 'Done.',
	});
});

test('a widget before a check stays in place when restored', () => {
	const text = '::widget(id=1)\n\n::check';

	const message: ChatMessage = {
		role: 'assistant',
		text,
		check: activity.check,
		widgets: [
			{
				id: 1,
				source: 'usage',
				args: {},
				updated_at: 0,
				value: { status: 'ok', text: '1' },
			},
		],
	};

	expect(
		anchored({ ...message, ...snapshot_text(message) }).text,
	).toBe(text);
});

test('only real markers on either side of a report become notes', () => {
	const text = `::change(index=0)\n\n${report}\n\n::command(index=0)\n\n::check`;
	const saved = `_Edited \`x\`._\n\n${report}\n\n_Ran \`ls\`: exit code 0._\n\n_Check \`test\`: exit code 0._`;
	expect(transcript_text({ ...activity, text })).toBe(saved);
	expect(
		anchored({ ...activity, ...snapshot_text({ ...activity, text }) })
			.text,
	).toBe(text);
});

test('restore keeps marker_text verbatim without rewriting fenced notes', () => {
	const notes =
		'_Edited `x`._\n\n_Ran `ls`: exit code 0._\n\n_Check `test`: exit code 0._';

	const quoted = `\`\`\`text\n${notes}\n\`\`\``;
	const original = `${quoted}\n\n::change(index=0)\n\n::command(index=0)\n\n::check`;

	const restored = anchored({
		...activity,
		...snapshot_text({ ...activity, text: original }),
	});

	expect(restored.text).toBe(original);
});

test('a streaming fence without a close leaves real markers active', () => {
	const text =
		'  Before.  \n\n\n```ts\nlet x;\n\n::command(index=0)\n\nAfter.';

	expect(
		transcript_text({
			role: 'assistant',
			text,
			commands: activity.commands,
		}),
	).toBe(
		text.replace('::command(index=0)', '_Ran `ls`: exit code 0._'),
	);
});

test('fences keep literal lines and surrounding whitespace without reformatting', () => {
	const text = `  Before.\r\n\r\n\r\n  \`\`\`\`md\r\n\`\`\`\r\n${markers}\n\`\`\`\`\n~~~text\n${markers}\n~~~\n\nAfter.   \n`;
	expect(transcript_text({ role: 'assistant', text })).toBe(text);
});
