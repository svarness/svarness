import type { CommandReport, SavedCase } from 'svarness';

export type SaveOptions = {
	name?: string;
	turn?: number;
	argv?: string[];
};

function capture_tokens(text: string) {
	const tokens: { raw: string; value: string }[] = [];
	let raw = '';
	let value = '';
	let quote = '';

	for (const char of text) {
		if (quote) {
			if (char === quote) quote = '';
			else value += char;
		} else if (char === '"' || char === "'") quote = char;
		else if (/\s/.test(char)) {
			if (raw) tokens.push(Object.freeze({ raw, value }));
			raw = value = '';
			continue;
		} else if (char === '\\') {
			throw new Error('Quote literal backslashes.');
		} else value += char;
		raw += char;
	}

	if (quote) throw new Error('Unclosed quote in command arguments.');

	if (raw) tokens.push(Object.freeze({ raw, value }));

	return Object.freeze(tokens);
}

export const save_action = 'save';

export function parse_save(
	text: string,
	pattern: string,
): SaveOptions | undefined {
	const name = new RegExp(pattern);
	const tokens = capture_tokens(text);
	const options: SaveOptions = {};
	const split = tokens.findIndex(({ raw }) => raw === '--');
	const end = split < 0 ? tokens.length : split;
	const named = end > 0 && !tokens[0].raw.startsWith('-');

	if (named) {
		if (!name.test(tokens[0].raw))
			throw new Error('Supply a valid case name.');
		options.name = tokens[0].raw;
	}

	const flag = named ? 1 : 0;

	if (flag < end) {
		if (tokens[flag].raw !== '--turn') return;
		const turn = tokens[flag + 1]?.raw;

		if (
			end !== flag + 2 ||
			!/^[1-9]\d*$/.test(turn) ||
			!Number.isSafeInteger(Number(turn))
		)
			throw new Error('Use --turn N with a number from /eval turns.');
		options.turn = Number(turn);
	}

	if (split >= 0) {
		const argv = tokens.slice(split + 1);

		if (!argv[0]?.value.trim())
			throw new Error('Supply a check command after --.');

		if (argv.some(({ value }) => value.includes('\0')))
			throw new Error('Check arguments cannot contain NUL.');
		options.argv = argv.map(({ value }) => value);
	}

	return options;
}

export function turn_list(
	turns: { turn: number; preview: string }[],
): CommandReport {
	return {
		title: 'File changes by user turn',
		sections: [
			turns.length
				? {
						rows: turns.map(({ turn, preview }) => ({
							label: String(turn),
							value: preview,
						})),
					}
				: {
						text: 'No turn has changed files yet. Only recorded edits still applied count, not shell writes.',
					},
		],
		actions: [
			{
				command: '/eval save [name] --turn N',
				description: 'Save a turn',
			},
		],
	};
}

const untracked_shown = 8;

export function save_result(saved: SavedCase): CommandReport {
	const {
		name,
		dir,
		turn,
		commit,
		files,
		commands,
		untracked,
		outside,
	} = saved;

	return {
		title: `Saved eval case ${name}`,
		summary:
			`${dir}/ │ turn ${turn}, base ${commit.slice(0, 8)}, ` +
			(saved.patch
				? `start.patch with ${files} file${files === 1 ? '' : 's'}`
				: 'no start.patch (reconstruction matches HEAD)'),
		sections: [
			{
				title: 'Replay notes',
				rows: [
					'Approximate start: the case reverses recorded edits against the current HEAD and working tree. Later commits, missing history and unrecorded writes may affect replay.',
					commands &&
						`${commands} shell command${commands === 1 ? '' : 's'} recorded from this turn on. Their file changes may remain.`,
					saved.compacted &&
						'Only the selected prompt is saved, not earlier messages or compaction summaries.',
					saved.images &&
						'The prompt is the message text; its attached images are not saved.',
					saved.excluded &&
						`Recorded paths left out (ignored or in the case folder): ${saved.excluded}.`,
					untracked.length &&
						`Untracked files copied into start.patch: ${untracked.slice(0, untracked_shown).join(', ')}${untracked.length > untracked_shown ? `, +${untracked.length - untracked_shown} more` : ''}.`,
					outside.length &&
						`Left out, outside the repository: ${outside.join(', ')}.`,
					'Review the saved files for secrets before sharing or running.',
					saved.check
						? `Check saved, not run. Verify it: svarness eval verify --case ${name}`
						: 'Add a check to "checks": [] in case.json before running the case, e.g. { "name": "test", "argv": ["pnpm", "test"] }.',
				]
					.filter((line): line is string => typeof line === 'string')
					.map((label) => ({ label })),
			},
		],
		actions: [
			{
				command: `svarness eval run --case ${name} --model <provider/model>`,
				description: 'Run it',
			},
		],
	};
}
