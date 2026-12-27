import {
	eval_workspace,
	write_files,
} from '@svarness/eval-case/testing';
import { load_cases, type EvalCase } from '../cases.ts';

export const says = (name: string, file: string, text: string) => ({
	name,
	argv: [
		process.execPath,
		'{checks}/file-text.js',
		file,
		'--has',
		text,
	],
});

export async function temp_case(): Promise<EvalCase> {
	const { scratch } = await eval_workspace();

	await write_files(scratch, {
		'scratch/case.json': JSON.stringify({
			prompt: 'Update answer.txt.',
			checks: [says('says new', 'answer.txt', 'new')],
		}),
		'scratch/fixture/answer.txt': 'old\n',
	});

	const [task] = await load_cases(scratch);

	return task;
}
