import type { GateStep } from './gate.ts';

export type TriedChange = { pattern: string; reason: string };

export function proposer_prompt(
	evidence: string,
	tried: readonly TriedChange[],
	skill: string,
): string {
	const earlier = tried.length
		? tried
				.map(
					(item, index) =>
						`${index + 1}. ${item.pattern}: ${item.reason}`,
				)
				.join('\n')
		: 'None yet.';

	return `You are improving the svarness harness (this repository) so the model fails fewer eval tasks. The model stays fixed; change the harness.

How to choose and make the change:

${skill}

Failed eval runs on the current harness, with what the model did:

${evidence}

Changes already tried this run and rejected (do not repeat them):

${earlier}

Make exactly one change aimed at one failure pattern from the evidence. Do not edit tools/benchmarks/cases or the eval checks: a change that makes a check easier is not a harness improvement. Run \`pnpm run check\` and the tests for the packages you changed, and fix what they report. Start your final reply with one line \`Pattern: <the failure pattern and the change>\`, then say what you changed and why.`;
}

export function pattern_of(reply: string): string {
	const line =
		/^\s*Pattern:\s*(.+)$/m.exec(reply)?.[1] ??
		reply.trim().split('\n')[0] ??
		'';

	return line.trim().slice(0, 200) || 'Unnamed change';
}

const step_lines = (steps: readonly GateStep[]) =>
	steps
		.map(
			(step) =>
				`### ${step.passed ? 'Passed' : 'Failed'}: ${step.name}\n\n\`\`\`\n${step.detail}\n\`\`\``,
		)
		.join('\n\n');

export function pull_request_body(
	pattern: string,
	reply: string,
	steps: readonly GateStep[],
	proposer_errors: readonly string[],
): string {
	const errors = proposer_errors.length
		? proposer_errors.map((error) => `- ${error}`).join('\n')
		: 'None.';

	return `Proposed by \`pnpm run eval improve\`: svarness changed its own harness, and the change passed the gate.

**Pattern:** ${pattern}

## The proposer's account

${reply.trim()}

## Gate

${step_lines(steps)}

## Errors in the proposer's own session

${errors}

Review before merging: the gate measures eval results, not code quality.`;
}
