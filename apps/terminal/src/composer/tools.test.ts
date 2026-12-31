import { open_test_session } from '@svarness/app/test/session';
import { Conversation } from '@svarness/core';
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { render_app } from '../test/app.ts';
import { host_clipboard } from '../test/env.ts';
import { frame_with } from '../test/frames.ts';

async function fixture(width = 90) {
	const workspace = mkdtempSync(join(tmpdir(), 'composer-'));
	onTestFinished(() =>
		rmSync(workspace, { recursive: true, force: true }),
	);
	vi.stubEnv('XDG_CONFIG_HOME', join(workspace, 'config'));
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});

	const { chat, session, close } = open_test_session(
		undefined,
		undefined,
		undefined,
		undefined,
		workspace,
	);

	onTestFinished(close);

	const ui = await render_app(chat, {
		width,
		services: session.services,
	});

	const keys = ui.mockInput;

	async function choose(label: string) {
		keys.pressKey('g', { ctrl: true });
		await frame_with(ui, 'Preview message');
		await keys.typeText(label);
		await frame_with(ui, '› ' + label);
		keys.pressEnter();
	}

	return {
		ui,
		keys,
		choose,
		chat,
		workspace,
		library: session.services.library!,
	};
}

test('preview and expansion preserve editable source and caret', async () => {
	const { ui, keys, chat } = await fixture();
	await keys.pasteBracketedText('# Check\n\nUse `code`.');
	keys.pressArrow('left');
	keys.pressKey('p', { meta: true });
	const view = await frame_with(ui, 'Preview: Main chat');
	expect(view).toContain('Use code.');
	expect(view).toContain('Use `code`.');
	expect(view).toContain('tokens');
	keys.pressEscape();
	keys.pressKey('m', { meta: true });
	await frame_with(ui, 'Alt+M shrink');
	keys.pressEscape();
	await keys.typeText(' here');
	await frame_with(ui, 'Use `code` here.');
	keys.pressEnter();
	await vi.waitFor(() =>
		expect(chat.messages[0]?.text).toBe(
			'# Check\n\nUse `code` here.',
		),
	);
});

test('prompt search only edits on accept and stashes the unsent draft', async () => {
	const chat = new Conversation({ model: { async reply() {} } });
	chat.restore([
		{ role: 'user', text: 'old prompt' },
		{ role: 'assistant', text: 'reply' },
	]);

	const ui = await render_app(chat, {
		width: 80,
		earlier_prompts: () => ['previous session'],
	});

	const keys = ui.mockInput;
	await keys.typeText('unsent');
	keys.pressKey('r', { ctrl: true });
	await frame_with(ui, 'Search prompts');
	await keys.typeText('previous');
	keys.pressEscape();
	await ui.waitForFrame(
		(s) => !s.includes('Search prompts') && s.includes('unsent'),
	);
	keys.pressKey('r', { ctrl: true });
	await frame_with(ui, 'Search prompts');
	await keys.typeText('previous');
	keys.pressEnter();
	await ui.waitForFrame(
		(s) =>
			!s.includes('Search prompts') && s.includes('previous session'),
	);
	keys.pressKey('g', { ctrl: true });
	await frame_with(ui, 'Preview message');
	await keys.typeText('swap');
	await frame_with(ui, 'Swap with stashed draft');
	keys.pressEnter();
	await frame_with(ui, 'unsent');
	expect(chat.messages).toHaveLength(2);
});

test('named drafts restore the caret and snippets insert without sending', async () => {
	const { ui, keys, choose, chat, library } = await fixture();
	await keys.typeText('go now');

	for (let i = 0; i < 3; i++) keys.pressArrow('left');
	keys.pressKey('s', { ctrl: true });
	await frame_with(ui, 'Save draft');
	await keys.typeText('later');
	keys.pressEnter();
	await vi.waitFor(() =>
		expect(library.list()).toEqual([
			{ kind: 'draft', name: 'later', text: 'go now', caret: 3 },
		]),
	);
	await choose('Stash draft');
	await ui.waitForFrame((s) => !s.includes('go now'));
	await choose('Open saved draft');
	await frame_with(ui, '› later');
	keys.pressEnter();
	await frame_with(ui, 'Restored text only');
	library.save({
		kind: 'snippet',
		name: 'word',
		text: 'right ',
		caret: 6,
	});
	await choose('Insert snippet');
	await frame_with(ui, '› word');
	keys.pressEnter();
	await frame_with(ui, 'go right now');
	expect(chat.messages).toEqual([]);
});

test('Tab expands a project snippet at the caret without sending', async () => {
	const { ui, keys, chat, workspace } = await fixture();

	const personal = join(workspace, 'config', 'svarness', 'snippets');

	const project = join(workspace, '.svarness', 'snippets');
	mkdirSync(personal, { recursive: true });
	mkdirSync(project, { recursive: true });
	writeFileSync(join(personal, 'branch.md'), 'personal copy');
	writeFileSync(join(personal, 'audit.md'), 'Review');
	writeFileSync(join(project, 'branch.md'), 'first version');
	await keys.typeText('ok now');

	for (let i = 0; i < 3; i++) keys.pressArrow('left');
	await keys.typeText(';');
	await frame_with(ui, ';audit');
	await keys.typeText('br');
	await ui.waitForFrame(
		(s) => s.includes(';branch') && !s.includes(';audit'),
	);
	writeFileSync(join(project, 'branch.md'), 'Commit.\nPush\n');
	keys.pressTab();
	await frame_with(ui, 'ok Commit.');
	await keys.typeText(' ');
	await frame_with(ui, 'Push now');
	expect(chat.messages).toEqual([]);
	keys.pressEnter();
	await vi.waitFor(() =>
		expect(chat.messages[0]?.text).toBe('ok Commit.\nPush now'),
	);
});

test('Ctrl+G saves a Markdown snippet and Esc leaves its trigger literal', async () => {
	const { ui, keys, choose, workspace } = await fixture();
	await keys.typeText('Review this');
	await choose('Save as snippet');
	await frame_with(ui, 'Save snippet');
	await keys.typeText('review');
	keys.pressEnter();
	await frame_with(ui, 'Saved snippet: review');
	expect(
		readFileSync(
			join(workspace, '.svarness', 'snippets', 'review.md'),
			'utf8',
		),
	).toBe('Review this\n');
	await keys.typeText(' ;re');
	await frame_with(ui, ';review');
	keys.pressEscape();
	await ui.waitForFrame(
		(s) => !s.includes('Snippets') && s.includes('Review this ;re'),
	);
});

test('Alt+Q quotes the selected passage at the caret, not the whole reply', async () => {
	const { ui, keys, chat } = await fixture();
	chat.restore([
		{ role: 'assistant', text: 'Before chosen words after' },
	]);
	await keys.typeText('Regarding:');

	const rows = (await frame_with(ui, 'chosen words')).split(
		String.fromCharCode(10),
	);

	const row = rows.findIndex((line) => line.includes('chosen words'));
	const col = rows[row].indexOf('chosen words');
	host_clipboard.writeText.mockResolvedValueOnce({
		status: 'written',
	});
	await ui.mockMouse.drag(col, row, col + 12, row);
	await frame_with(ui, 'Copied');
	keys.pressKey('q', { meta: true });
	const frame = await frame_with(ui, '> chosen words');
	expect(frame).not.toContain('> Before');
	expect(frame).toContain('Regarding:');
});

test('quote and copy use original Markdown, not the rendered transcript', async () => {
	const { ui, keys, choose, chat } = await fixture();
	const text = '# Details\nUse `code`.';
	chat.restore([{ role: 'assistant', text }]);
	await frame_with(ui, 'Use code.');
	keys.pressKey('q', { meta: true });
	await frame_with(ui, 'Quote a message');
	keys.pressEnter();
	await frame_with(ui, '> Use `code`.');
	await choose('Copy message');
	await frame_with(ui, 'Copy original Markdown');
	host_clipboard.writeText.mockResolvedValueOnce({
		status: 'written',
	});
	keys.pressEnter();
	await vi.waitFor(() =>
		expect(host_clipboard.writeText.mock.calls.at(-1)?.[0]).toBe(
			text,
		),
	);
});
