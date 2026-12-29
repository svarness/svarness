import type { ExtraTool } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { prompt_sections, reply_prompt_parts } from './index.ts';

const tool = (
	name: string,
	codemode: 'also' | 'only',
	summary: string,
): ExtraTool => ({
	name: `sample__${name}`,
	description: '',
	parameters: { type: 'object' },
	codemode,
	group: { name: 'sample', summary },
	run: async () => ({ text: '' }),
});

function group_text(extra_tools: ExtraTool[]) {
	const parts = reply_prompt_parts(
		{
			messages: [],
			signal: new AbortController().signal,
			on_event() {},
			extra_tools,
		},
		{
			tools: true,
			docs: false,
		},
	);

	return prompt_sections(parts)
		.filter((s) => ['Codemode tools', 'Tool groups'].includes(s.name))
		.map((s) => s.text)
		.join('');
}

test('workflow guidance needs the docs tool and a writable local session, not a pre-existing skill', () => {
	const hint = (change: boolean, docs: boolean, remote = false) =>
		prompt_sections({
			tools: true,
			change,
			docs,
			role_remote: remote,
			command: false,
			context: false,
			widgets: false,
			views: false,
			recall: false,
		}).find((s) => s.name === 'Workflows')?.text;

	expect(hint(true, true, true)).toBeUndefined();

	expect(hint(true, true)).toContain('"skills" with svarness_docs');
	expect(hint(false, true)).toBeUndefined();
	expect(hint(true, false)).toBeUndefined();
});

test('a group with a declared and a codemode-only tool is listed once, without claiming all its tools are undeclared', () => {
	expect(
		group_text([
			tool('a', 'also', 'Mixed.'),
			tool('b', 'only', 'Mixed.'),
		]),
	).toBe(
		'These groups include tools available only in codemode:\n- sample: Mixed.\n',
	);
});

test('a summary over 250 characters is cut with an ellipsis, on whole characters', () => {
	const cut = (summary: string) =>
		group_text([tool('a', 'also', summary)])
			.split(': ')
			.pop()!
			.trimEnd();

	expect(cut('a'.repeat(300))).toBe(`${'a'.repeat(249)}…`);

	const emoji = cut('a'.repeat(249) + '😀' + 'b'.repeat(10));

	expect(emoji.isWellFormed()).toBe(true);
	expect(Array.from(emoji)).toHaveLength(250);
	expect(cut('a'.repeat(250))).toBe('a'.repeat(250));
});
