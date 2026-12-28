import type { WorkspaceResult } from 'svarness';
import type {
	Agent,
	BranchLanding,
	MergeQuestion,
} from '../agent.ts';
import { error_text } from '../checked-tool.ts';
import type { BranchOutcome, BranchPort } from '../checkout.ts';
import { branch_outcome_text } from './review.ts';

export class BranchDesk {
	readonly #in_flight = new Set<Promise<BranchOutcome>>();
	readonly #port?: BranchPort;
	readonly #tell: (text: string) => void;
	readonly #open: () => boolean;
	readonly #invalidate?: () => void;
	readonly #ask?: (branch: MergeQuestion) => Promise<boolean>;

	constructor(
		port: BranchPort | undefined,
		tell: (text: string) => void,
		open: () => boolean,
		ask?: (branch: MergeQuestion) => Promise<boolean>,
		invalidate?: () => void,
	) {
		this.#port = port;
		this.#tell = tell;
		this.#open = open;
		this.#ask = ask;
		this.#invalidate = invalidate;
	}

	// Keep the parent checkout alive for Git operations, not pending UI prompts.
	drain() {
		return Promise.allSettled(this.#in_flight);
	}

	async #run(
		operation: Promise<BranchOutcome>,
	): Promise<BranchOutcome> {
		this.#in_flight.add(operation);

		try {
			return await operation;
		} catch (error) {
			return {
				ok: false,
				reason: error_text(error),
			};
		} finally {
			this.#in_flight.delete(operation);
		}
	}

	async arrived(agent: Agent) {
		const { result } = agent;
		const port = this.#port;

		if (
			!port ||
			!result?.kept ||
			!agent.prompt_branch ||
			!this.#open()
		)
			return;

		agent.hand_back = { phase: 'publishing', result };
		this.#invalidate?.();

		const published = await this.#run(
			port.publish(result, agent.task),
		);

		if (published.ok)
			return this.#landed(agent, result, 'published', published.text);

		if (!this.#ask || !this.#open())
			return this.#landed(agent, result, 'kept');

		agent.hand_back = { phase: 'asking', result };
		this.#invalidate?.();
		let merge: boolean;

		try {
			merge = await this.#ask({
				agent: agent.name,
				branch: result.branch,
				commits: result.commits,
				diffstat: result.diffstat,
			});
		} catch (error) {
			return this.#landed(agent, result, 'kept', error_text(error));
		}

		if (!merge || !this.#open())
			return this.#landed(agent, result, 'kept');

		agent.hand_back = { phase: 'merging', result };
		this.#invalidate?.();
		const merged = await this.#run(port.merge(result));

		if (merged.ok) this.#landed(agent, result, 'merged', merged.text);
		else this.#landed(agent, result, 'kept', merged.reason);
	}

	#landed(
		agent: Agent,
		result: WorkspaceResult,
		phase: BranchLanding,
		detail = '',
	) {
		agent.hand_back = { phase, result, detail };
		this.#invalidate?.();

		if (this.#open())
			this.#tell(
				branch_outcome_text(agent.name, result, phase, detail),
			);
	}
}
