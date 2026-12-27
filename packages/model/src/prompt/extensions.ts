import { basename, dirname } from 'node:path';
import { docs_tool_name } from '../tools/docs.ts';

export type ExtensionsInfo = {
	folders: { path: string; scope: 'user' | 'project' }[];
	loaded: string[];
	names?: Readonly<Record<string, string>>;
	skill_dirs?: string[];
	failed: { file: string; error: string }[];
};

function extension_name(file: string) {
	const name = basename(file).replace(/\.(ts|mts|js|mjs|cjs)$/, '');

	return name === 'index' ? basename(dirname(file)) : name;
}

export function extensions_text(
	info: ExtensionsInfo | undefined,
	options: { docs: boolean },
) {
	if (!info) return '';
	const { folders, loaded, failed, names } = info;

	const label = (file: string) =>
		`${names?.[file] ?? extension_name(file)} (${file})`;

	const list = [
		...loaded.map(label),
		...failed.map(
			({ file, error }) => `${label(file)} failed to load: ${error}`,
		),
	];

	return [
		'Use extension hooks to automate actions on events. Extensions handle keys, drafts, tools, workspaces, settings, themes, skills (api.register_skills) and commands (api.register_command). Prompt with ctx.ui.select, ctx.ui.input, ctx.ui.secret, ctx.ui.form or ctx.ui.panel. Install in ' +
			folders
				.map(
					({ path, scope }) =>
						`${path} (${scope === 'user' ? 'every project' : 'this project'})`,
				)
				.join(' and ') +
			'.',
		list.length
			? `Extensions now: ${list.join('; ')}.`
			: 'No extension is loaded now.',
		options.docs
			? `Use ${docs_tool_name}: "installing-extensions" for setup, "custom-extensions" to write one, "style-guide" for layout, colour and typography. Search by feature and check "harness-api" for exact signatures in this version.`
			: '',
		'Use svarness install npm:name [--project] for packages. Edit loose files with edit_file or write_file. File edits and F2 extension toggles take effect on the next /reload. If an extension blocks a call and the user did not ask to lift that rule, name the extension and ask; do not edit it to get past the block.',
	]
		.filter(Boolean)
		.join(' ');
}
