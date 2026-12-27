import {
	capabilities_summary,
	commands,
	commands_now,
	tools_help,
} from '@svarness/app/commands/commands';
import {
	fields,
	Settings,
} from '@svarness/app/settings/settings.svelte';
import { observability_ranges } from '@svarness/domain';
import { built_in_tool_names } from '@svarness/model';
import { notice_text } from '@svarness/presentation';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';

const docs = join(import.meta.dirname, '../../../docs');

const contributor_pages = ['releases.md', 'extensions.md'];

const pages = readdirSync(docs)
	.filter((f) => f.endsWith('.md') && !contributor_pages.includes(f))
	.map((f) => [f, readFileSync(join(docs, f), 'utf8')] as const);

test('every slash command has an entry in docs/commands.md', () => {
	const page = readFileSync(join(docs, 'commands.md'), 'utf8');

	const missing = commands.filter(
		(c) => !page.includes(`| \`${c.label}\` `),
	);

	expect(missing.map((c) => c.label)).toEqual([]);
});

const has_word = (text: string, word: string) =>
	new RegExp(
		`(?<![\\w-])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`,
	).test(text);

test('has_word matches whole words only', () => {
	expect(has_word('connected, list', 'on')).toBe(false);
	expect(has_word('setup, on, off', 'on')).toBe(true);
});

test('the guide and model prompt list trace and report options for /observability', () => {
	const page = readFileSync(join(docs, 'commands.md'), 'utf8');

	const row =
		page
			.split('\n')
			.find((line) => line.includes('| `/observability`')) ?? '';

	const summary = capabilities_summary(
		commands.filter((c) => c.id === 'observability'),
	);

	for (const option of ['tui', ...observability_ranges]) {
		expect(has_word(row, option)).toBe(true);
		expect(has_word(summary, option)).toBe(true);
	}
});

test('docs/commands.md lists exactly the commands that wait for a reply', () => {
	const page = readFileSync(join(docs, 'commands.md'), 'utf8');
	const start = page.indexOf('While a reply runs');
	const text = page.slice(start, page.indexOf('\n\n', start));

	const listed = [...text.matchAll(/`(\/[a-z-]+)`/g)].map(
		(m) => m[1],
	);

	const waiting = commands
		.filter((c) => c.changes)
		.map((c) => c.label);

	const marked = (idle: boolean) =>
		commands_now(idle, commands)
			.filter((c) => c.description.endsWith('(after the reply)'))
			.map((c) => c.label);

	expect(listed.toSorted()).toEqual(waiting.toSorted());
	expect(marked(false)).toEqual(waiting);
	expect(marked(true)).toEqual([]);
});

test('every command with a feature page is described there', () => {
	const own = ['help', 'tools'];

	const missing = commands.filter(
		(c) =>
			!own.includes(c.id) &&
			!pages.some(
				([file, text]) =>
					file !== 'commands.md' && text.includes(c.label),
			),
	);

	expect(missing.map((c) => c.label)).toEqual([]);
});

test('every docs page has a title and description', () => {
	for (const [file, text] of pages)
		expect(text, file).toMatch(
			/^---\ntitle: .+\ndescription:\s*\S.*\n(\s+.*\n)*---\n/,
		);
});

test('the capabilities summary lists every command and stays short', () => {
	const summary = capabilities_summary(commands);

	for (const c of commands) expect(summary).toContain(c.label);
	expect(summary.length).toBeLessThan(900);
});

test('docs/settings.md lists every setting with its default', () => {
	const page = readFileSync(join(docs, 'settings.md'), 'utf8');
	const settings = new Settings();

	const rows = page
		.split('\n')
		.filter((line) => line.startsWith('| '))
		.map((line) => line.split('|').map((cell) => cell.trim()));

	const header = rows[0] ?? [];
	const column = header.indexOf('Default');

	expect(column).toBeGreaterThan(0);

	const documented = new Map(
		rows.map((cells) => [cells[1], cells[column]]),
	);

	expect(
		Object.fromEntries(
			fields.map((field) => [
				field.label,
				documented.get(field.label),
			]),
		),
	).toEqual(
		Object.fromEntries(
			fields.map((field) => [field.label, settings.shown(field)]),
		),
	);
});

test('/tools names every tool the model can be offered', () => {
	for (const name of built_in_tool_names)
		expect(notice_text(tools_help)).toContain(name);
});
