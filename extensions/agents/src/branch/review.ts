import type { ExtensionContext, WorkspaceResult } from 'svarness';
import type { BranchLanding, MergeQuestion } from '../agent.ts';

const files_shown = 12;
const merge = 'Merge';
const keep = 'Not now';

function branch_label(
	agent: string,
	{ branch, commits }: Pick<WorkspaceResult, 'branch' | 'commits'>,
) {
	return `${branch} (${commits} commit${commits === 1 ? '' : 's'} by agent ${agent})`;
}

export async function ask_merge(
	ui: Pick<ExtensionContext['ui'], 'select'>,
	branch: MergeQuestion,
) {
	const files = branch.diffstat
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);

	const summary = files.pop();
	const more = files.length - files_shown;

	const question = [
		`${merge} ${branch_label(branch.agent, branch)} into the checkout's current branch?`,
		`${keep} keeps the branch without merging.`,
		...files.slice(0, files_shown),
		...(more > 0
			? [`… ${more} more ${more === 1 ? 'file' : 'files'}`]
			: []),
		...(summary ? [summary] : []),
	].join('\n');

	return (await ui.select(question, [merge, keep])) === merge;
}

export function branch_outcome_text(
	agent: string,
	result: WorkspaceResult,
	landing: BranchLanding,
	detail = '',
) {
	const own = branch_label(agent, result);

	return {
		published: `${own} is pushed and a pull request is open: ${detail} Its changes are not in the checkout.`,
		merged: `The user merged ${own} into their checkout. ${detail} Its changes are in the checkout now.`,
		kept: detail
			? `${own} was not merged: ${detail} The branch is kept, and its changes are not in the checkout.`
			: `${own} was kept without merging it. Its changes are not in the checkout.`,
	}[landing];
}
