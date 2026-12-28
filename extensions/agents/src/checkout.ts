import type {
	ConversationScope,
	LocalWorkspace,
	WorkspaceResult,
} from 'svarness';
import type { GitHelpers } from './git.ts';
import { merge_branch, publish_branch } from './land-branch.ts';
import { open_worktree } from './worktree.ts';

export type BranchOutcome =
	| { ok: true; text: string }
	| { ok: false; reason: string };

export type BranchPort = {
	publish(
		result: WorkspaceResult,
		task: string,
	): Promise<BranchOutcome>;
	merge(result: WorkspaceResult): Promise<BranchOutcome>;
};

export type Checkout = {
	worktree?: (name: string) => Promise<LocalWorkspace>;
	branches?: BranchPort;
};

export function checkout(
	{
		cwd,
		checkout: local,
	}: Pick<ConversationScope, 'cwd' | 'checkout'>,
	helpers: GitHelpers,
	redact?: (text: string) => string,
): Checkout {
	if (!cwd || !local) return {};

	return {
		async worktree(name) {
			const tree = await open_worktree(cwd, name, helpers);

			try {
				const ports = await local(tree.root);

				return {
					...tree,
					ports,
					intro: `You work in a git worktree of your own at ${tree.root}, not in the user's checkout at ${tree.repo}. Relative paths and commands start in the worktree. A path under ${tree.repo} means the same path under ${tree.root}: change it there.`,
				};
			} catch (error) {
				await tree.close().catch(() => {});
				throw error;
			}
		},
		branches: {
			publish(result, task) {
				const heading = redact?.(task)
					.split(/[\r\n]/, 1)[0]
					.trim();

				return publish_branch(cwd, result, helpers, heading);
			},
			merge: (result) => merge_branch(cwd, result, helpers),
		},
	};
}
