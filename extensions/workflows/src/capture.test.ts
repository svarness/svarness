import type { SavedCase } from 'svarness';
import { expect, test, vi } from 'vite-plus/test';
import { parse_save, save_result } from './capture.ts';
import { eval_command } from './extension.ts';
import {
	capture_turn,
	case_name_of,
	replay_turns,
	type SaveHost,
} from './save.ts';

const host = { case_name_pattern: '^[a-z-]+$', error_text: String };
const signal = new AbortController().signal;

const saved: SavedCase = {
	name: 'fix',
	dir: '.svarness/evals/fix',
	turn: 2,
	commit: '123456789abcdef',
	files: 1,
	patch: true,
	commands: 0,
	compacted: false,
	images: 0,
	excluded: 0,
	untracked: [],
	outside: [],
	check: false,
};

function fixture() {
	const history = {
		phase: 'idle',
		title: 'Fix!',
		turns: [
			{ turn: 1, prompt: 'Discuss', changes_applied: 0 },
			{ turn: 2, prompt: 'Fix\n[hidden] now', changes_applied: 1 },
			{ turn: 3, prompt: 'Other', changes_applied: 0 },
		],
	};

	const save = vi.fn<SaveHost['engine']['save']>(
		async (_, handle, name, argv) => ({
			...saved,
			turn: handle.turn,
			name,
			check: !!argv,
		}),
	);

	const session = {
		turns: () => history,
		can_write: () => true,
		export_turn: vi.fn((turn: number) => ({ turn })),
		redact: (text: string) => text.replaceAll('private', '[hidden]'),
	};

	const capture = {
		session,
		engine: { save },
		workspace: '/project',
	};

	const run = (args: string) =>
		eval_command(args, { signal, capture }, host);

	return { run, save, session, history, capture };
}

test('save uses the selected turn and preserves exact quoted argv, never executing or echoing it', async () => {
	const { run, save } = fixture();

	const text = JSON.stringify(
		await run(
			`save fix --turn 2 -- node -e 'private script' -- --turn 2 --flag="a  b" '' '$HOME; *' 'a\\b'`,
		),
	);

	expect(save).toHaveBeenCalledExactlyOnceWith(
		'/project',
		{ turn: 2 },
		'fix',
		[
			'node',
			'-e',
			'private script',
			'--',
			'--turn',
			'2',
			'--flag=a  b',
			'',
			'$HOME; *',
			'a\\b',
		],
		signal,
	);
	expect(text).toContain(
		'Check saved, not run. Verify it: svarness eval verify --case fix',
	);
	expect(text).not.toContain('private');
	expect(text).not.toContain('Add a check');
});

test('malformed selectors and invalid checks never fall back to the default turn', async () => {
	const { run, save } = fixture();

	for (const args of [
		'../other',
		'"fix"',
		'--turn',
		'--turn 0',
		'--turn 2.0',
		'--turn 9007199254740992',
		'--turn 2 --turn 2',
		'--turn "2"',
		'--',
		'-- "" test',
		'-- node a\0b',
		'-- "unfinished',
		'-- bad\\escape',
	])
		expect(() => parse_save(args, host.case_name_pattern)).toThrow();

	for (const args of ['save two words', 'save --unknown', 'other'])
		await run(args);

	for (const number of [1, 3])
		await expect(run(`save --turn ${number}`)).rejects.toThrow(
			'no recorded edits',
		);
	expect(save).not.toHaveBeenCalled();
});

test('turns and defaults use retained edits and masked prompts in original order', async () => {
	const { run, save, history } = fixture();
	expect(await run('turns')).toMatchObject({
		sections: [{ rows: [{ label: '2', value: 'Fix [hidden] now' }] }],
	});
	await run('save');
	expect(save).toHaveBeenCalledWith(
		'/project',
		{ turn: 2 },
		'fix',
		undefined,
		signal,
	);
	history.turns[1].changes_applied = 0;
	await expect(run('save')).rejects.toThrow(
		'No turn has changed files',
	);
	expect((await run('turns')).sections[0].text).toContain(
		'No turn has changed files',
	);
	expect(case_name_of('Fix the Login bug!')).toBe(
		'fix-the-login-bug',
	);
	expect(case_name_of('???')).toBe('case');
	expect(case_name_of('a'.repeat(80))).toHaveLength(48);
});

test('model saves only completed edits and refuses mixed changes or read-only sessions', async () => {
	const { session, history, capture, run, save } = fixture();
	history.phase = 'replying';
	await expect(run('save')).rejects.toThrow(
		'Finish the current turn',
	);
	await expect(
		capture_turn(capture, { name: 'fix', turn: 3 }, signal),
	).rejects.toThrow('Turn 3');

	const receipt = await capture_turn(
		capture,
		{ name: 'fix', argv: ['private'] },
		signal,
	);

	expect(JSON.parse(receipt)).toMatchObject({
		turn: 2,
		check_status: 'Check saved, not run.',
	});
	expect(receipt).not.toContain('private');
	history.turns[2].changes_applied = 1;
	expect(replay_turns(session)).not.toContain('Other');
	await expect(
		capture_turn(capture, { name: 'fix' }, signal),
	).rejects.toThrow('already changed files');
	session.can_write = () => false;
	await expect(
		capture_turn(capture, { name: 'fix' }, signal),
	).rejects.toThrow('Cannot capture');
	expect(save).toHaveBeenCalledOnce();
});

test('receipts report reconstruction warnings without returning original file contents', () => {
	const report = save_result({
		...saved,
		commands: 1,
		compacted: true,
		images: 1,
		excluded: 2,
		untracked: ['note.txt'],
		outside: ['[hidden]'],
	});

	expect(report.summary).toBe(
		'.svarness/evals/fix/ │ turn 2, base 12345678, start.patch with 1 file',
	);

	for (const fact of [
		'current HEAD',
		'1 shell command',
		'compaction summaries',
		'attached images',
		'ignored',
		'note.txt',
		'outside the repository: [hidden]',
		'Add a check',
		'svarness eval run --case fix --model',
	])
		expect(JSON.stringify(report)).toContain(fact);
});
