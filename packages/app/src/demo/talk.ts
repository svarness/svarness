import { warn_percent } from '@svarness/domain';
import type { Step } from './step.ts';

export const components: Step = async ({ say, head, next, num }) => {
	await head();
	await say(
		[
			'Replies are Markdown: _emphasis_, *strong*, `inline code` and highlighted code. Click [Svelte](https://svelte.dev) to open the browser or `greet.ts:2` to preview the highlighted line. [README.md](README.md) opens rendered; :key[Tab] shows its source.',
			'',
			'```ts',
			'export function greet(name: string) {',
			'\treturn `Hello, ${name}!`;',
			'}',
			'```',
			'',
			'A _directive_ can sit inside a sentence, like :status[Ready](kind=success), or take a whole block, like the chart below. Try :key[F2] → Appearance → Status badges to change the badge style.',
			'',
			':::callout(kind=tip)',
			'This callout, the chart, tree and progress bar below are all live components.',
			':::',
			'',
			':::chart(type=bar, title="Tests per package")',
			'| package | tests |',
			'|---|--:|',
			'| core | 14 |',
			'| model | 21 |',
			'| history | 8 |',
			'| views | 17 |',
			':::',
			'',
			':::tree(title="Tour workspace")',
			'- README.md',
			'- CHANGELOG.md',
			'- greet.ts',
			'- greet.test.ts',
			':::',
			'',
			`::progress(value=1, max=${num('providers')}, label="Tour steps")`,
			'',
			':::details(summary="How the tour works")',
			'Only the model is scripted. Files, widgets and storage are real, in a temporary folder.',
			':::',
			'',
			'Usage so far, read live from telemetry:',
			'',
			'::usage(scope=session)',
			'',
			'Try: click the details line to open it, and press PgUp to scroll back to the chart. Press Ctrl+End to follow the conversation again.',
			'',
			next(),
		].join('\n'),
	);
};

export const usage: Step = async ({ say, head, next }) => {
	await head();
	await say(
		[
			'Every reply ends with how long it took. Ctrl+T adds its model, requests, tokens and cost. This tour reports scripted numbers, so they grow as you go.',
			'',
			`The footer shows how full the context is: the last request's input against the model's window, here a scripted 128k. It turns to the warning colour from ${warn_percent}%. With a real model, F2 → Context and compaction sets the window per model. Each \`/context\` bar shows one part’s share of the last request.`,
			'',
			'`/session` shows your ID. Outside the demo, give that ID to another live session on this machine to message you across workspaces.',
			'',
			'`/usage` charts tokens and tool calls. Expand This workspace for totals and failures. `/watch usage scope=workspace` pins the workspace totals shown here:',
			'',
			'::usage(scope=workspace)',
			'',
			'Try: `/observability` opens the standalone dashboard. Choose Current session to inspect turns, tools, events and context. `/observability tui` opens the terminal timeline. Ctrl+P pins it. F2 → Widget width adjusts the column. `/observability 7d` shows the weekly report.',
			'',
			next(),
		].join('\n'),
	);
};
