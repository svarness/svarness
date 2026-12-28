import type {
	Evaluation,
	ExtensionSession,
	SavedCase,
} from 'svarness';
import type { SaveOptions } from './capture.ts';

type History = ReturnType<ExtensionSession['turns']>;

export type SaveHost = {
	session: Pick<
		ExtensionSession,
		'turns' | 'export_turn' | 'can_write' | 'redact'
	>;
	engine: Pick<Evaluation, 'save'>;
	workspace: string;
};

export const case_name_of = (text: string) =>
	text
		.toLowerCase()
		.replaceAll(/[^a-z0-9]+/g, '-')
		.replaceAll(/^-+|-+$/g, '')
		.slice(0, 48)
		.replace(/-+$/, '') || 'case';

const no_changes =
	'No turn has changed files yet. Only recorded edits still applied count, not shell writes.';

function completed({ phase, turns }: History) {
	return phase === 'replying' ? turns.slice(0, -1) : turns;
}

export function eval_turns(turns: History['turns']) {
	return turns
		.filter((turn) => turn.changes_applied)
		.map(({ turn, prompt }) => {
			const line = prompt.replace(/\s+/g, ' ').trim();
			const chars = Array.from(line);

			return {
				turn,
				preview:
					chars.length > 80
						? chars.slice(0, 79).join('') + '…'
						: line,
			};
		});
}

export function replay_turns(
	session: Pick<ExtensionSession, 'turns'>,
) {
	const turns = eval_turns(completed(session.turns()));

	return turns.length
		? [
				'File changes by user turn',
				...turns.map(({ turn, preview }) => `${turn}: ${preview}`),
			].join('\n')
		: no_changes;
}

export async function save_case(
	{ session, engine, workspace }: SaveHost,
	options: SaveOptions,
	signal: AbortSignal,
	from_tool = false,
): Promise<SavedCase> {
	signal.throwIfAborted();

	if (from_tool && !session.can_write())
		throw new Error('Cannot capture changes in this session.');
	const history = session.turns();

	if (!from_tool && history.phase !== 'idle')
		throw new Error('Finish the current turn before saving a case.');

	if (
		history.phase === 'replying' &&
		history.turns.at(-1)?.changes_applied
	)
		throw new Error(
			'This turn already changed files. Save the case in a new turn.',
		);
	const turns = completed(history);

	const selected =
		options.turn === undefined
			? turns.findLast((turn) => turn.changes_applied)
			: turns.find((turn) => turn.turn === options.turn);

	if (!selected?.changes_applied)
		throw new Error(
			options.turn === undefined
				? no_changes
				: `Turn ${options.turn} has no recorded edits still applied.`,
		);

	const name =
		options.name ?? case_name_of(history.title ?? selected.prompt);

	const handle = session.export_turn(selected.turn);

	try {
		const saved = await engine.save(
			workspace,
			handle,
			name,
			options.argv,
			signal,
		);

		signal.throwIfAborted();

		return {
			...saved,
			name: session.redact(saved.name),
			dir: session.redact(saved.dir),
			commit: session.redact(saved.commit),
			outside: saved.outside.map((path) => session.redact(path)),
			untracked: saved.untracked.map((path) => session.redact(path)),
		};
	} catch (error) {
		signal.throwIfAborted();
		throw new Error(
			session.redact(
				error instanceof Error
					? error.message
					: 'Could not save the case.',
			),
		);
	}
}

export async function capture_turn(
	host: SaveHost,
	options: SaveOptions & { name: string },
	signal: AbortSignal,
) {
	const saved = await save_case(host, options, signal, true);

	return JSON.stringify({
		...saved,
		untracked: saved.untracked.slice(0, 8),
		untracked_total: saved.untracked.length,
		note: 'Approximate start: later commits, missing history and unrecorded writes may affect replay. Review the saved files for secrets before sharing or running.',
		check_status: saved.check
			? 'Check saved, not run.'
			: 'No check saved.',
	});
}
