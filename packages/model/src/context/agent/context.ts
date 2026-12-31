import type { ToolCall } from '@svarness/ai';
import type { AgentInfo, ReplyEvent } from '@svarness/domain';
import { config_dir_parts, expand_home } from '@svarness/domain';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import type { ExtensionsInfo } from '../../prompt/extensions.ts';
import { role_path } from '../../role-file.ts';
import { workspace_input } from '../../tools/workspace.ts';
import { instruction_files } from '../instruction-files.ts';
import { folder_chain, path_key } from '../paths.ts';
import { discover_skills, type AgentSkill } from './skills.ts';

export type AgentContext = {
	role_file?: string;
	role?: string;
	role_remote?: boolean;
	extensions?: ExtensionsInfo;
	project?: boolean;
	files: { path: string; content: string }[];
	skills: AgentSkill[];
	warnings: string[];
	cwd: string;
	home: string;
};

export const svarness_skills = (home: string) =>
	resolve(...config_dir_parts(home, process.env), 'skills');

const project_skills = (cwd: string) =>
	resolve(cwd, '.agents', 'skills');

function project_folders(cwd: string) {
	const dirs: string[] = [];

	for (const dir of folder_chain(cwd)) {
		dirs.push(dir);

		if (existsSync(join(dir, '.git'))) return dirs;
	}

	return [resolve(cwd)];
}

export function load_agent_context({
	worktree,
	...options
}: {
	cwd: string;
	worktree?: string;
	home: string;
	project: boolean;
	extensions?: ExtensionsInfo;
}): AgentContext {
	const { cwd, home, project, extensions } = options;
	const agent_dir = resolve(home, '.agents');
	const files = instruction_files(agent_dir, cwd, home, project);
	const dirs = project ? project_folders(cwd) : [];
	const repo = dirs.at(-1);

	const local = (path: string) =>
		worktree && repo ? resolve(worktree, relative(repo, path)) : path;

	// Keep the parent's instructions, but name project files in the checkout.
	if (worktree)
		for (const file of files)
			if (dirs.includes(dirname(file.path)))
				file.path = local(file.path);

	return {
		...options,
		cwd: worktree ?? cwd,
		files,
		...discover_skills({
			project: dirs.map((dir) => project_skills(local(dir))),
			svarness: svarness_skills(home),
			user: join(agent_dir, 'skills'),
			extension: extensions?.skill_dirs,
		}),
	};
}

export function workflow_preference_hint(
	context: AgentContext,
): string {
	const { project, cwd, home } = context;

	if (project === undefined) return '';

	if (!project)
		return 'Project context is off. For project workflow preferences, tell the user to turn it on in F2. Do not save a personal skill instead.';

	if (path_key(cwd) === path_key(home))
		return 'No separate project skills folder here. Do not save project workflow preferences as personal skills.';

	const path = join(project_skills(cwd), '<name>', 'SKILL.md');

	return `For a project workflow preference ("always use this for …"), edit the matching project skill or create ${JSON.stringify(path)}, never a personal skill. Use YAML frontmatter with "name: <name>" and a narrow "description: Use when …". Give steps and checks or reference an existing skill. Edit the description to change the preference. To remove it, use "Use when explicitly requested by name."`;
}

export function agent_info(context: AgentContext): AgentInfo {
	return {
		files: context.files.map((f) => ({
			path: f.path,
			bytes: Buffer.byteLength(f.content),
		})),
		skills: context.skills.map((s) => ({
			name: s.name,
			description: s.description,
			path: s.filePath,
			scope: s.sourceInfo.scope,
			hidden: s.disableModelInvocation,
		})),
		warnings: context.warnings,
	};
}

export function create_agent_source(
	cwd: string,
	project: () => boolean,
	home = homedir(),
	extensions?: () => ExtensionsInfo | undefined,
) {
	const context = (worktree?: string) => ({
		...load_agent_context({
			cwd,
			worktree,
			home,
			project: project(),
			extensions: extensions?.(),
		}),
		role_file: role_path(),
	});

	return { context, info: () => agent_info(context()) };
}

export const skills_for_model = (context: AgentContext) =>
	context.skills.filter((s) => !s.disableModelInvocation);

export const prompt_xml = (text: string) =>
	text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&apos;');

export const file_block = ({
	path,
	content,
}: AgentContext['files'][number]) =>
	`<project_instructions${path ? ` path="${prompt_xml(path)}"` : ''}>\n${content}\n</project_instructions>`;

export function skills_block(
	context: AgentContext,
	can_read: boolean,
) {
	if (!can_read) return '';
	const skills = skills_for_model(context);

	if (!skills.length) return '';

	const entries = skills.map(
		(skill) => `  <skill>
    <name>${prompt_xml(skill.name)}</name>
    <description>${prompt_xml(skill.description)}</description>
    <location>${prompt_xml(skill.filePath)}</location>
  </skill>`,
	);

	return `The following skills provide specialized instructions for specific tasks.
Use the read tool to load a skill's file when the task matches its description.
Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.

<available_skills>
${entries.join('\n')}
</available_skills>`;
}

export function agent_prompt(
	context: AgentContext,
	can_read: boolean,
) {
	const parts: string[] = [];

	if (context.files.length)
		parts.push(
			[
				'Project-specific instructions and guidelines:',
				...context.files.map(file_block),
			].join('\n\n'),
		);

	const skills = skills_block(context, can_read);

	if (skills) parts.push(skills);

	return parts.join('\n\n');
}

export function read_receipt(
	call: ToolCall,
	failed: boolean,
	context?: AgentContext,
): ReplyEvent | undefined {
	if (call.name !== 'read') return;
	const path = workspace_input(call, 'path');

	if (!path) return;

	if (!failed && context) {
		const full = path_key(
			resolve(context.cwd, expand_home(path, context.home)),
		);

		const skill = skills_for_model(context).find(
			(s) => path_key(s.filePath) === full,
		);

		if (skill) return { type: 'skill', name: skill.name };
	}

	return { type: 'read', path, failed };
}
