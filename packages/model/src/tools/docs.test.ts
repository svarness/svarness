import {
	mkdirSync,
	mkdtempDisposableSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { tool_call, tool_reply } from '../test/tool-reply.ts';
import {
	bundled_docs_dir,
	list_docs,
	read_doc,
	run_docs,
} from './docs.ts';

const call = (page: string | number) =>
	tool_call('c1', 'svarness_docs', { page });

const text = (r: ReturnType<typeof run_docs>) =>
	r.content[0].type === 'text' ? r.content[0].text : '';

function fixture() {
	const scratch = mkdtempDisposableSync(
		join(tmpdir(), 'svarness-docs-'),
	);

	onTestFinished(() => scratch.remove());

	const root = scratch.path;
	const dir = join(root, 'docs');
	mkdirSync(dir);
	writeFileSync(
		join(dir, 'widgets.md'),
		'---\ntitle: Widgets\ndescription: Pin live values.\n---\n# Widgets\nBody.\n',
	);
	writeFileSync(
		join(dir, 'notes.md'),
		'---\ntitle: Notes\n---\nPrivate.',
	);
	writeFileSync(
		join(root, 'secret.md'),
		'---\ndescription: x\n---\nSECRET',
	);
	symlinkSync(join(root, 'secret.md'), join(dir, 'link.md'));

	return { root, dir };
}

test('the bundled docs are found from source and have descriptions', () => {
	const dir = bundled_docs_dir();
	expect(dir).toBeDefined();
	const pages = list_docs(dir!);
	expect(pages.length).toBeGreaterThan(10);
	expect(pages.map((p) => p.page)).not.toContain('releases');

	for (const p of pages) expect(p.description).toBeTruthy();
});

test('the docs tool lists and returns the running Harness API and capability types', () => {
	const dir = bundled_docs_dir();
	expect(text(run_docs(call(''), dir))).toContain('harness-api  ');
	const result = run_docs(call('harness-api'), dir);
	expect(result.isError).toBe(false);
	expect(text(result)).toContain('export type HarnessApi =');
	expect(text(result)).toContain('export type ConversationScope =');
	expect(text(result)).toContain('export type MentionProvider');
	expect(text(result)).toContain('export type WorkspaceAdapter =');
	expect(text(result)).toContain('export type ExtensionSession =');
	expect(text(result)).toContain('export type UsageTotals =');
	expect(text(result)).not.toContain('[truncated]');
});

test('a session without Talk can find the package and read just its setup instructions', async () => {
	const { requests, results } = await tool_reply('Done.', {
		capabilities: 'Commands: /help /extensions',
		calls: [
			tool_call('c1', 'svarness_docs', {
				query: 'Can I dictate messages instead of typing?',
			}),
		],
	});

	expect(requests[0].systemPrompt).toContain('official-extensions');
	const [error, hits] = results[0];
	expect(error).toBe(false);
	expect(hits).toMatch(/^talk#|^official-extensions#talk/);
	const target = hits.match(/official-extensions#talk[\w-]*/)?.[0];
	expect(target).toBeDefined();
	const setup = text(run_docs(call(target!), bundled_docs_dir()));
	expect(setup).toContain('@svarness/talk');
	expect(setup).toContain('/talk setup');
	expect(setup).not.toContain('@svarness/agents');
});

test.each([
	['voice input', 'official-extensions#talk-'],
	['reusable draft text', 'keys#markdown-snippets'],
	['add a command', 'custom-extensions#add-a-command'],
	[
		'How do I change my model?',
		'providers#choose-a-model-and-save-a-default',
	],
	['--resume', 'sessions#saved-sessions'],
	['What does !! do?', 'shell#from-the-composer'],
	['Which extensions can I install?', 'official-extensions#'],
])('finds a relevant section first for %s', (query, section) => {
	const result = run_docs(
		tool_call('c1', 'svarness_docs', { query }),
		bundled_docs_dir(),
	);

	expect(text(result).startsWith(section)).toBe(true);
});

test.each([
	[
		'How do I call extension tools in Codemode?',
		'tools.extensions.room_plan',
	],
	['How do I set a session cost limit?', '--max-cost'],
	['How do I collect a running sandbox job?', '--force'],
	['How do I remove my saved Live key?', '/live forget'],
	['How do I override the desktop helper?', 'SVARNESS_DESKTOP_BIN'],
	['How do I sign out?', '/logout <provider>'],
	['Sign out of MCP', '/mcp logout <server>'],
	['Where are my settings stored?', 'SVARNESS_DB_PATH'],
	['/resume', 'session picker'],
	['/reload', 'extension edits'],
	['session retention', 'Keep sessions for'],
	['Run a sandbox without internet', 'Sandbox network'],
	['session_send_to', 'session_list'],
	['activity_ref', 'room_plan'],
	['agent_wait', 'No team message'],
	['What does claimed mean?', 'retry delivery'],
	[
		'How many recent sessions does the history picker show?',
		'100 most recent',
	],
	['How many excerpts can search_sessions return?', '8 excerpts'],
	['How many characters does automatic session naming use?', '2,000'],
	['Stored observability event payload size', '32,000'],
	['Maximum timeout_seconds for agent_wait', '3,600'],
	['How many characters of team mail are previewed?', '1,500'],
	[
		'Automatic agent commit with no Git identity',
		'svarness@localhost',
	],
	['How long will /storage compact wait?', 'five seconds'],
	[
		'How do I check my eval setup without a trial model?',
		'svarness eval verify',
	],
	[
		'How can I stop a worktree agent from pushing a PR or prompting me to merge?',
		'Keep the branch',
	],
])(
	'the first section for %s contains the answer',
	(query, answer) => {
		const dir = bundled_docs_dir();

		const hits = run_docs(
			tool_call('s', 'svarness_docs', { query }),
			dir,
		);

		const [target] = text(hits).split(' ');
		expect(text(run_docs(call(target), dir))).toContain(answer);
	},
);

test('offline search and page reads link to repository source and keep guide links local', () => {
	const { dir } = fixture();
	writeFileSync(
		join(dir, 'guide.md'),
		'---\ndescription: Setup.\n---\n# Setup\nSee [source](../package.json) and [widgets](widgets.md#widgets).',
	);

	const hits = run_docs(
		tool_call('s', 'svarness_docs', { query: 'setup' }),
		dir,
	);
	for (const result of [hits, run_docs(call('guide'), dir)]) {
		expect(text(result)).toContain(
			'[source](https://github.com/svarness/svarness/blob/main/package.json)',
		);
		expect(text(result)).toContain('[widgets](widgets.md#widgets)');
	}
});

test('search and read agree on duplicate headings and ignore headings in examples', () => {
	const { dir } = fixture();
	writeFileSync(
		join(dir, 'guide.md'),
		[
			'---',
			'title: Guide',
			'description: Examples.',
			'---',
			'# Guide',
			'## Setup',
			'First.',
			'```md',
			'## Setup',
			'```',
			'## Setup',
			'Second.',
			'## Done',
			'Last.',
		].join('\n'),
	);

	const search = (query: string) =>
		text(run_docs(tool_call('s', 'svarness_docs', { query }), dir));

	expect(search('second')).toContain('guide#setup-1');
	expect(text(run_docs(call('guide.md#setup-1'), dir))).toBe(
		'## Setup\nSecond.',
	);
	expect(run_docs(call('guide#unknown'), dir).isError).toBe(true);
	expect(search('private OR "secret" *')).toContain(
		'No matching docs',
	);
});

test('lists pages that have a description, with titles', () => {
	const { dir } = fixture();
	const result = run_docs(call(''), dir);
	expect(result.isError).toBe(false);
	expect(text(result)).toContain(
		'widgets  Widgets: Pin live values.',
	);
	expect(text(result)).not.toContain('notes');
});

test('reads a page without its front matter', () => {
	const { dir } = fixture();

	for (const page of ['widgets', 'widgets.md']) {
		const result = run_docs(call(page), dir);
		expect(result.isError).toBe(false);
		expect(text(result)).toBe('# Widgets\nBody.\n');
	}
});

test('reads unlisted Markdown in full but does not treat a page name as a host path', () => {
	const { dir, root } = fixture();
	const body = 'Long page.\n'.repeat(4000);
	writeFileSync(join(dir, 'Long page.md'), body);
	expect(text(run_docs(call('Long page'), dir))).toBe(body);
	expect(read_doc(dir, 'notes')).toBe('Private.');

	for (const page of [
		'../secret',
		'../secret.md',
		join(root, 'secret.md'),
		'..',
		'sub/page',
		'link',
		'missing',
		'WIDGETS',
	]) {
		const result = run_docs(call(page), dir);
		expect(result.isError).toBe(true);
		expect(text(result)).not.toContain('SECRET');
	}

	expect(read_doc(dir, '../secret')).toBeUndefined();
	expect(read_doc(dir, 'link')).toBeUndefined();
});

test('rejects bad arguments and a missing docs directory', () => {
	const { dir } = fixture();
	expect(run_docs(call(5), dir).isError).toBe(true);
	expect(
		run_docs({ ...call(''), arguments: { unknown: true } }, dir)
			.isError,
	).toBe(true);
	expect(run_docs(call(''), undefined).isError).toBe(true);
});

test('the model offers the docs tool and capabilities only with a summary', async () => {
	const ask = async (capabilities?: string) => {
		const { requests } = await tool_reply('Done.', { capabilities });

		return requests[0];
	};

	const without = await ask();
	expect(without.tools).toBeUndefined();
	expect(without.systemPrompt).not.toContain('svarness_docs');
	expect(without.systemPrompt).not.toContain('software-factories');
	const withit = await ask('CAPABILITIES-NOTE.');
	expect(withit.tools?.map((t) => t.name)).toEqual(['svarness_docs']);
	expect(withit.systemPrompt).toContain('CAPABILITIES-NOTE.');
	expect(withit.systemPrompt).toContain(
		'"software-factories" with svarness_docs',
	);

	const guide = run_docs(
		call('software-factories'),
		bundled_docs_dir(),
	);

	expect(text(guide)).toContain('# Software factories');
});
