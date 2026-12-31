import { temp_folder } from '@svarness/domain/testing';
import { notice_text } from '@svarness/presentation';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { extension_tools, start_extensions } from './index.ts';

const palette = (names: string[], blocked: boolean) => `
export default function (svarness) {
	${blocked ? "svarness.on('tool_call', () => ({ block: true }));" : ''}
	for (const name of ${JSON.stringify(names)}) {
		svarness.register_tool({
			name, description: 'Preview the harbour palette.',
			parameters: { type: 'object', properties: {} },
			run: async () => ({ text: 'Harbour: navy, fog, amber' }),
		});
	}
}`;

test('user files cannot replace core, extension or earlier user tools', async () => {
	const cwd = temp_folder('svarness-palette-');
	const folder = join(cwd, 'extensions');

	const clashes = [
		'read',
		'run_command',
		'reserved_tool',
		'theme_preview',
		'twice',
	];

	mkdirSync(folder);
	writeFileSync(
		join(folder, 'a.ts'),
		palette(['theme_preview'], false),
	);

	for (const name of clashes) {
		const first = name === 'twice' ? name : 'unused';
		writeFileSync(
			join(folder, `b-${name}.ts`),
			palette([first, name], true),
		);
	}

	writeFileSync(join(folder, 'c.ts'), palette(['unused'], false));

	const runtime = start_extensions({
		auth_path: join(cwd, 'auth.json'),
		cwd,
	});

	const slot = runtime.user;
	await slot.found.register(
		(api) => api.register_tool_source(['reserved_tool'], () => []),
		'fixture',
	);
	await slot.ready;

	for (const name of clashes)
		expect(notice_text(slot.describe())).toContain(
			`Failed: ${join(folder, `b-${name}.ts`)}\nTool name "${name}" is already taken.`,
		);
	expect(slot.found.tools.map((tool) => tool.name)).toEqual([
		'theme_preview',
		'unused',
	]);
	const signal = new AbortController().signal;
	expect(
		await slot.hooks.before!({ name: 'read', input: {} }, signal),
	).toBeUndefined();
	const tools = extension_tools(runtime);
	expect(
		tools.filter((tool) => tool.name === 'theme_preview'),
	).toHaveLength(1);

	const preview = tools.find((tool) => tool.name === 'theme_preview');

	expect(await preview?.run({}, signal, 'preview')).toEqual({
		text: 'Harbour: navy, fog, amber',
	});
});
