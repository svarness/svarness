import { turn_data } from '@svarness/core';
import {
	argv_schema,
	case_name_pattern,
	cases_folder,
	start_patch,
	write_case,
} from '@svarness/eval-case';
import { parse_model_id } from '@svarness/model';
import { relative } from 'node:path';
import * as v from 'valibot';
import { project_defaults } from '../command.ts';
import { run_eval } from '../eval/command.ts';
import { project_advice } from '../replay/advice.ts';
import type { Evaluation } from './api.ts';

export { eval_reports } from '../reports.ts';

export const evaluation: Evaluation = {
	case_name_pattern: case_name_pattern.source,
	cases_folder,
	project_advice,
	valid_model: (id) => !!parse_model_id(id.trim()),
	async run(workspace, command, args, signal) {
		const lines: string[] = [];
		await run_eval(
			args,
			workspace,
			{
				...project_defaults(),
				signal,
				report: (text) => lines.push(text),
			},
			'Check the case and models.',
			command,
		);

		return lines.join('\n');
	},
	async save(workspace, handle, name, argv, signal) {
		signal.throwIfAborted();

		if (!v.is(v.pipe(v.string(), v.regex(case_name_pattern)), name))
			throw new Error('Supply a valid case name.');

		if (
			argv !== undefined &&
			(!v.is(argv_schema, argv) ||
				!argv[0].trim() ||
				argv.some((arg) => arg.includes('\0')))
		)
			throw new Error('Supply a check command with no NULs in argv.');

		const { prompt, changes, commands, compacted, images } =
			turn_data(handle);

		const { commit, patch, files, outside, untracked, excluded } =
			await start_patch(workspace, changes);

		signal.throwIfAborted();
		turn_data(handle); // Recheck the originating session after reconstruction.

		const { dir } = await write_case(
			cases_folder(workspace),
			name,
			{
				prompt,
				base: {
					commit,
					...(patch.length && { patch: 'start.patch' }),
				},
				checks: argv ? [{ name: 'test', argv }] : [],
			},
			patch,
		);

		signal.throwIfAborted();

		return {
			name,
			dir: relative(workspace, dir),
			turn: handle.turn,
			commit,
			files,
			patch: !!patch.length,
			commands,
			compacted,
			images,
			excluded,
			untracked,
			outside,
			check: !!argv,
		};
	},
};
