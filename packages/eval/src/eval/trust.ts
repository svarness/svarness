import { decide_trust, type TrustStore } from '@svarness/model';
import { relative } from 'node:path';
import { outside_eval_root } from '../case/index.ts';

export type CasesTrustInput = {
	workspace: string;
	cases: string;
	override?: boolean;
	setting: string;
	store: TrustStore;
};

const in_project = (workspace: string, path: string) => {
	const from = relative(workspace, path);

	return from !== '' && !outside_eval_root(from);
};

export function cases_trust_problem(
	input: CasesTrustInput,
): string | undefined {
	const { workspace, cases, override, setting, store } = input;

	if (!in_project(workspace, cases)) return undefined;

	const { trusted, from } = decide_trust({
		cwd: workspace,
		store,
		setting,
		override,
	});

	if (trusted) return undefined;

	const state = trusted === false ? 'not trusted' : 'not trusted yet';

	const fix =
		trusted === false
			? 'Change it with /trust in svarness here, the Project trust setting, or --approve for this run'
			: 'Run svarness here and answer /trust, set Project trust to Always, or pass --approve for this run';

	return `${cases} holds commands that run as you, and ${workspace} is ${state} (${from}). ${fix} (docs/trust.md).`;
}
