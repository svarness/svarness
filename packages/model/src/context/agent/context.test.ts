import type { ReplyEvent } from '@svarness/domain';
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { tool_call, tool_reply } from '../../test/tool-reply.ts';
import {
	agent_info,
	agent_prompt,
	create_agent_source,
	load_agent_context,
	workflow_preference_hint,
} from './context.ts';

function write(path: string, text: string) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

const skill = (name: string, description: string, body = 'Do it.') =>
	`---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`;

function project_fixture(folder = 'work') {
	vi.stubEnv('XDG_CONFIG_HOME', undefined);
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const root = mkdtempSync(join(tmpdir(), 'svarness-agent-'));
	onTestFinished(() =>
		rmSync(root, { recursive: true, force: true }),
	);
	const home = join(root, 'home');
	const cwd = join(home, folder, 'app');
	mkdirSync(cwd, { recursive: true });

	return {
		home,
		cwd,
		skills: join(cwd, '.agents', 'skills'),
		user_skills: join(home, '.agents', 'skills'),
		load: (project = true) =>
			load_agent_context({ cwd, home, project }),
	};
}

test('context files come from ~/.agents, parents up to home and the workspace', () => {
	const { home, cwd, load } = project_fixture();
	write(join(home, '.agents', 'AGENTS.md'), 'user rules');
	write(join(home, 'work', 'CLAUDE.md'), 'work rules');
	write(join(cwd, 'AGENTS.md'), 'app rules');

	expect(load().files.map((f) => f.content)).toEqual([
		'user rules',
		'work rules',
		'app rules',
	]);

	write(join(cwd, 'CLAUDE.md'), 'ignored');
	expect(load().files.map((f) => f.content)).not.toContain('ignored');
});

test('the walk includes home but not its parent and injects a linked file only once', () => {
	const { home, cwd, load } = project_fixture();
	write(join(dirname(home), 'AGENTS.md'), 'outside');
	write(join(home, 'CLAUDE.MD'), 'home');
	const personal = join(home, '.agents', 'AGENTS.MD');
	write(personal, '\uFEFFpersonal');
	symlinkSync(personal, join(dirname(cwd), 'AGENTS.md'));
	write(join(cwd, 'AGENTS.md'), 'regular');
	write(join(cwd, 'AGENTS.override.md'), 'override');

	const files = load().files;
	expect(files.map((file) => file.content)).toEqual([
		'personal',
		'home',
		'override',
	]);
	expect(dirname(files[0].path)).toBe(dirname(personal));
});

test.each(['work', '..notes'])(
	'a worktree nested under %s shadows the main checkout only for the same filename',
	(folder) => {
		const { home, cwd, load } = project_fixture(folder);
		const git = join(home, '.git', 'worktrees', 'app');
		write(join(git, 'HEAD'), 'ref: refs/heads/app');
		write(join(git, 'commondir'), '../..');
		write(join(cwd, '.git'), `gitdir: ${git}\n`);
		write(join(home, 'AGENTS.md'), 'main');
		write(join(cwd, 'CLAUDE.md'), 'other');
		expect(load().files.map((f) => f.content)).toEqual([
			'main',
			'other',
		]);
		write(join(cwd, 'AGENTS.md'), 'nested');
		expect(load().files.map((f) => f.content)).toEqual(['nested']);
	},
);

test('turning project context off leaves only the user files and skills', () => {
	const { home, cwd, skills, user_skills, load } = project_fixture();
	write(join(home, '.agents', 'AGENTS.md'), 'user rules');
	write(join(cwd, 'AGENTS.md'), 'app rules');
	write(
		join(user_skills, 'mine', 'SKILL.md'),
		skill('mine', 'User skill.'),
	);
	write(
		join(skills, 'ours', 'SKILL.md'),
		skill('ours', 'Project skill.'),
	);

	const loaded = load(false);
	expect(loaded.files.map((f) => f.content)).toEqual(['user rules']);
	expect(loaded.skills.map((s) => s.name)).toEqual(['mine']);

	const hint = workflow_preference_hint(loaded);
	expect(hint).toContain('Project context is off');
	expect(hint).toContain('F2');
	expect(hint).not.toContain(home);
});

test('a workspace at home cannot offer a personal skill as a project preference', () => {
	const { home, user_skills } = project_fixture();
	write(join(user_skills, 'mine.md'), skill('mine', 'Personal.'));

	const context = load_agent_context({
		cwd: home,
		home,
		project: true,
	});

	expect(context.skills.map((s) => s.sourceInfo.scope)).toEqual([
		'user',
	]);
	expect(workflow_preference_hint(context)).not.toContain(home);
});

test('skills are found in the project and the user folder with their frontmatter', () => {
	const { skills, user_skills, load } = project_fixture();
	write(
		join(user_skills, 'release', 'SKILL.md'),
		skill('release', 'Cut a release.'),
	);
	write(
		join(skills, 'deploy', 'SKILL.md'),
		'---\ndescription: Ship it.\ndisable-model-invocation: true\n---\nSteps',
	);
	write(
		join(skills, 'broken', 'SKILL.md'),
		'---\nname: broken\n---\nNo description.',
	);

	const loaded = load();

	expect(
		loaded.skills
			.toSorted((a, b) => a.name.localeCompare(b.name))
			.map((s) => [
				s.name,
				s.description,
				s.sourceInfo.scope,
				s.disableModelInvocation,
			]),
	).toEqual([
		['deploy', 'Ship it.', 'project', true],
		['release', 'Cut a release.', 'user', false],
	]);
	expect(loaded.warnings.join('\n')).toContain(
		'description is required',
	);
});

test('svarness skills override shared skills but not the project', () => {
	const { home, skills, user_skills, load } = project_fixture();
	const personal = join(home, '.config/svarness/skills/ship.md');
	const shared = join(user_skills, 'ship.md');
	const local = join(skills, 'ship.md');
	write(shared, skill('ship', 'Shared.'));
	write(personal, skill('ship', 'For svarness.'));
	write(local, skill('ship', 'For this project.'));

	const project = load();
	expect(agent_info(project).skills).toMatchObject([
		{
			path: local,
			scope: 'project',
			description: 'For this project.',
		},
	]);
	expect(project.warnings).toEqual([
		`${local}: replaces the svarness skill ship (${personal})`,
		`${local}: replaces the user skill ship (${shared})`,
	]);

	const personal_only = load(false);
	expect(agent_info(personal_only).skills).toMatchObject([
		{ path: personal, scope: 'svarness' },
	]);
	expect(personal_only.warnings).toEqual([
		`${personal}: replaces the user skill ship (${shared})`,
	]);
});

test('XDG personal skills appear on the next turn without a reload', async () => {
	const { home, cwd } = project_fixture();
	const config = join(home, 'xdg');
	vi.stubEnv('XDG_CONFIG_HOME', config);
	const agent = create_agent_source(cwd, () => false, home);
	const dir = join(config, 'svarness', 'skills');
	const path = join(dir, 'review', 'SKILL.md');
	write(
		join(home, '.config/svarness/skills/other.md'),
		skill('other', 'Wrong root.'),
	);
	expect(agent.info().skills).toEqual([]);
	write(path, skill('review', 'Review changes.'));
	const { requests, events } = await read_turn(agent, path);
	expect(requests[0].systemPrompt).toContain(
		`Save new personal skills in "${dir}"`,
	);
	expect(requests[0].systemPrompt).toContain(
		`<location>${path}</location>`,
	);
	expect(skill_names(events)).toEqual(['review']);
});

test.each(['folder', 'file'])(
	'the nearest .git %s bounds project skills, nearest skill first',
	(marker) => {
		const { home, cwd: repo, skills: roots } = project_fixture();
		const cwd = join(repo, 'package', 'src');
		mkdirSync(cwd, { recursive: true });
		mkdirSync(join(dirname(repo), '.git'));
		write(
			join(dirname(repo), '.agents/skills/parent.md'),
			skill('parent', 'Outside.'),
		);

		if (marker === 'folder') mkdirSync(join(repo, '.git'));
		else write(join(repo, '.git'), 'gitdir: ../.git/worktrees/work');

		const local = join(dirname(cwd), '.agents/skills/build.md');
		const outer = join(roots, 'build.md');
		write(outer, skill('build', 'Repository build.'));
		write(local, skill('build', 'Package build.'));
		write(join(roots, 'ship.md'), skill('ship', 'Publish.'));
		const context = load_agent_context({ cwd, home, project: true });
		expect(context.skills.map((s) => s.filePath)).toEqual([
			local,
			join(roots, 'ship.md'),
		]);
		expect(context.warnings).toEqual([
			`${local}: replaces the project skill build (${outer})`,
		]);
		expect(
			load_agent_context({ cwd, home, project: false }).skills,
		).toEqual([]);
	},
);

test('outside Git the workspace does not inherit ancestor skills', () => {
	const { cwd, skills, load } = project_fixture();
	write(
		join(dirname(cwd), '.agents/skills/parent.md'),
		skill('parent', 'Outside.'),
	);
	write(join(skills, 'local.md'), skill('local', 'Inside.'));
	expect(load().skills.map((s) => s.name)).toEqual(['local']);
});

test('extension skills follow the current extension list and defer to project and user skills', () => {
	const { home, cwd, skills, user_skills } = project_fixture();
	const dir = join(home, 'extension');
	const bundled = join(dir, 'bundled.md');
	write(bundled, skill('bundled', 'Contributed.'));
	write(join(dir, 'build.md'), skill('build', 'Extension build.'));
	write(join(dir, 'ship.md'), skill('ship', 'Extension ship.'));
	write(join(skills, 'build.md'), skill('build', 'Project build.'));
	write(
		join(user_skills, 'ship.md'),
		skill('ship', 'Personal ship.'),
	);

	const extensions = {
		folders: [],
		loaded: [],
		failed: [],
		skill_dirs: [dir],
	};

	let project = true;
	let enabled = true;

	const source = create_agent_source(
		cwd,
		() => project,
		home,
		() => (enabled ? extensions : undefined),
	);

	const context = source.context();
	expect(context.extensions).toBe(extensions);
	expect(agent_prompt(context, true)).toContain(
		`<location>${bundled}</location>`,
	);
	expect(source.info().skills.map((s) => [s.name, s.scope])).toEqual([
		['build', 'project'],
		['ship', 'user'],
		['bundled', 'extension'],
	]);
	expect(context.warnings).toHaveLength(2);

	for (const warning of context.warnings)
		expect(warning).toContain('replaces the extension skill');
	project = false;
	expect(
		source.info().skills.find((s) => s.name === 'build')?.scope,
	).toBe('extension');
	enabled = false;
	expect(source.info().skills.map((s) => s.name)).toEqual(['ship']);
});

test('symlinks to one skill do not add conflicts or more names', () => {
	const { skills, user_skills, load } = project_fixture();
	write(
		join(skills, 'local', 'SKILL.md'),
		'---\ndescription: Shared.\n---\n',
	);
	mkdirSync(user_skills, { recursive: true });
	symlinkSync(join(skills, 'local'), join(user_skills, 'alias'));
	const context = load();
	expect(context.skills.map((s) => s.name)).toEqual(['local']);
	expect(context.warnings).toEqual([]);
});

test('only root Markdown and skill folders are discovered, respecting ignores and symlinks', () => {
	const { home, skills, load } = project_fixture();
	write(join(skills, 'extra.md'), skill('extra', 'Loose file.'));
	write(join(skills, 'README.md'), 'No metadata');
	write(join(skills, '.gitignore'), 'ignored/\nextra.md\n!extra.md');
	write(join(skills, '.ignore'), 'skip/');
	write(join(skills, 'tools', '.fdignore'), '/old/');
	write(
		join(skills, 'tools', 'note.md'),
		skill('note', 'Not a root file.'),
	);
	write(
		join(skills, 'tools', 'build', 'SKILL.md'),
		skill('build', 'Build.'),
	);

	for (const folder of [
		'.hidden',
		'node_modules',
		'ignored',
		'skip',
		'tools/old',
		'tools/build/support',
	])
		write(
			join(skills, folder, 'SKILL.md'),
			skill('omitted', 'Not offered.'),
		);
	write(
		join(home, 'dotfiles', 'SKILL.md'),
		skill('linked', 'Linked folder.'),
	);
	symlinkSync(join(home, 'dotfiles'), join(skills, 'link'));
	symlinkSync(skills, join(skills, 'cycle'));
	symlinkSync(join(home, 'missing'), join(skills, 'broken'));

	const context = load();
	expect(context.skills.map((s) => s.name).sort()).toEqual([
		'build',
		'extra',
		'linked',
	]);
	expect(context.warnings).toEqual([]);
});

test('YAML metadata keeps folded lines, escapes XML and warns without discarding an unusual name', () => {
	const { skills, load } = project_fixture();
	write(
		join(skills, 'a&b', 'SKILL.md'),
		[
			'\uFEFF---',
			'name: "a&b"',
			'description: >-',
			'  Read <this>',
			`  "quote" & 'note'.`,
			'disable-model-invocation: "true"',
			'---',
			'Private body.',
		].join('\r\n'),
	);
	const context = load();
	const prompt = agent_prompt(context, true);

	expect(context.warnings.join('\n')).toContain(
		'name contains invalid characters',
	);
	expect(prompt).toContain('<name>a&amp;b</name>');
	expect(prompt).toContain(
		'<description>Read &lt;this&gt; &quot;quote&quot; &amp; &apos;note&apos;.</description>',
	);
	expect(prompt).toContain(
		`<location>${join(skills, 'a&amp;b', 'SKILL.md')}</location>`,
	);
	expect(prompt).not.toContain('Private body.');
});

test('malformed YAML warns for declared skills but not unrelated loose Markdown', () => {
	const { skills, load } = project_fixture();
	const bad = join(skills, 'bad', 'SKILL.md');

	for (const path of [bad, join(skills, 'notes.md')])
		write(path, '---\ndescription: [\n---\n');
	const context = load();
	expect(context.skills).toEqual([]);
	expect(context.warnings).toEqual([expect.stringContaining(bad)]);
});

test('the prompt wraps context files and lists skills with name and description only', () => {
	const { cwd, skills, load } = project_fixture();
	write(join(cwd, 'AGENTS.md'), 'Use tabs.');
	write(
		join(skills, 'release', 'SKILL.md'),
		skill('release', 'Cut a release.', 'SECRET BODY'),
	);
	write(
		join(skills, 'hidden', 'SKILL.md'),
		'---\ndescription: Not offered.\ndisable-model-invocation: true\n---\nx',
	);

	const loaded = load();
	const prompt = agent_prompt(loaded, true);

	expect(prompt).toContain(
		`<project_instructions path="${join(cwd, 'AGENTS.md')}">\nUse tabs.\n</project_instructions>`,
	);
	expect(prompt).toContain('<name>release</name>');
	expect(prompt).toContain(
		'<description>Cut a release.</description>',
	);
	expect(prompt).not.toContain('SECRET BODY');
	expect(prompt).not.toContain('hidden');
	expect(prompt).toContain(
		"Use the read tool to load a skill's file when the task matches its description.",
	);
	expect(prompt).toContain(
		`<location>${join(skills, 'release', 'SKILL.md')}</location>`,
	);
	expect(agent_prompt(loaded, false)).not.toContain(
		'available_skills',
	);
	expect(
		agent_prompt({ ...loaded, files: [], skills: [] }, true),
	).toBe('');
});

test('info lists where things came from without their text', () => {
	const { home, cwd } = project_fixture();
	write(join(cwd, 'AGENTS.md'), 'Use tabs.');
	const source = create_agent_source(cwd, () => true, home);
	expect(source.info().files).toEqual([
		{ path: join(cwd, 'AGENTS.md'), bytes: 9 },
	]);
	expect(agent_info(source.context()).skills).toEqual([]);
});

function read_turn(
	agent: ReturnType<typeof create_agent_source>,
	path: string,
	failing = false,
) {
	return tool_reply('Done.', {
		agent: agent.context,
		capabilities: 'Local session.',
		on_change: async () => ({ text: 'ok', is_error: false }),
		calls: [tool_call('c1', 'read', { path })],
		tools: {
			async read(file) {
				if (failing) throw new Error('no such file');

				return `read ${file}`;
			},
			list: async () => '',
			codemode: async () => '',
		},
	});
}

const skill_names = (events: ReplyEvent[]) =>
	events.flatMap((e) => (e.type === 'skill' ? [e.name] : []));

test('the prompt lists the skill and reading its SKILL.md announces it, by any path form', async () => {
	const { home, cwd, skills, user_skills } = project_fixture();
	write(
		join(skills, 'release', 'SKILL.md'),
		skill('release', 'Cut a release.'),
	);
	write(
		join(user_skills, 'deploy', 'SKILL.md'),
		skill('deploy', 'Ship it.'),
	);
	const agent = create_agent_source(cwd, () => true, home);

	const relative = await read_turn(
		agent,
		'.agents/skills/release/SKILL.md',
	);

	expect(relative.requests[0].systemPrompt).toContain(
		'<name>release</name>',
	);
	expect(skill_names(relative.events)).toEqual(['release']);
	expect(relative.events.some((e) => e.type === 'read')).toBe(false);
	expect(
		relative.requests[0].tools?.map((t) => t.name),
	).not.toContain('load_skill');

	const absolute = await read_turn(
		agent,
		join(skills, 'release', 'SKILL.md'),
	);

	expect(skill_names(absolute.events)).toEqual(['release']);

	const tilde = await read_turn(
		agent,
		'~/.agents/skills/deploy/SKILL.md',
	);

	expect(skill_names(tilde.events)).toEqual(['deploy']);
});

test('the prompt distinguishes project snippets from personal snippets in the configured folder', async () => {
	const { cwd, home } = project_fixture();
	const config = join(home, 'my config');
	vi.stubEnv('XDG_CONFIG_HOME', config);
	const agent = create_agent_source(cwd, () => true, home);
	const { requests } = await read_turn(agent, 'notes.md');
	const prompt = requests[0].systemPrompt;

	expect(prompt).toContain(';name');
	expect(prompt).toContain(
		join(cwd, '.svarness', 'snippets', '<name>.md'),
	);
	expect(prompt).toContain(
		join(config, 'svarness', 'snippets', '<name>.md'),
	);
});

test('a local checkout keeps parent instructions and uses its own project skills', async () => {
	const { home, cwd, user_skills } = project_fixture();
	const repo = dirname(cwd);
	const tree = join(home, 'tree');
	mkdirSync(join(repo, '.git'));
	write(join(home, 'AGENTS.md'), 'parent rules');
	write(join(repo, 'AGENTS.md'), 'repository rules');
	write(join(cwd, 'AGENTS.md'), 'app rules');
	const personal = join(user_skills, 'mine.md');
	write(personal, skill('mine', 'Personal.'));
	const agent = create_agent_source(cwd, () => true, home);
	const context = () => agent.context(tree);
	const dir = join(tree, '.agents', 'skills');
	expect(workflow_preference_hint(context())).toContain(
		join(dir, '<name>', 'SKILL.md'),
	);
	const path = join(dir, 'build', 'SKILL.md');
	write(path, skill('build', 'Build in this checkout.'));

	const { requests, events } = await read_turn(
		{ ...agent, context },
		'.agents/skills/build/SKILL.md',
	);

	const prompt = requests[0].systemPrompt;
	expect(prompt).toContain('parent rules');
	expect(prompt).toContain('repository rules');
	expect(prompt).toContain('app rules');
	expect(prompt).toContain(join(tree, 'app', 'AGENTS.md'));
	expect(prompt).toContain(`<location>${path}</location>`);
	expect(prompt).toContain(`<location>${personal}</location>`);
	expect(prompt).not.toContain(repo);
	expect(skill_names(events)).toEqual(['build']);
	expect(agent.info().skills.map((s) => s.path)).toEqual([personal]);
});

test('a project migration preference is discoverable on the next turn without a reload', async () => {
	const { home, cwd, skills, user_skills } = project_fixture();
	const agent = create_agent_source(cwd, () => true, home);
	expect(agent.info().skills).toEqual([]);
	const hint = workflow_preference_hint(agent.context());
	expect(hint).toContain(join(skills, '<name>', 'SKILL.md'));
	expect(hint).not.toContain(user_skills);

	const path = join(skills, 'migrations', 'SKILL.md');
	const description = 'Use when writing database migrations.';
	const procedure = 'Check the rollback on a disposable database.';
	write(path, skill('migrations', description, procedure));

	const { requests, events } = await read_turn(agent, path);
	const prompt = requests[0].systemPrompt;
	expect(prompt).toContain(
		`<description>${description}</description>`,
	);
	expect(prompt).not.toContain(procedure);
	expect(skill_names(events)).toEqual(['migrations']);

	const explicit = 'Use when explicitly requested by name.';
	write(path, skill('migrations', explicit, procedure));
	const updated = agent_prompt(agent.context(), true);
	expect(updated).not.toContain(description);
	expect(updated).toContain(`<description>${explicit}</description>`);
});

test('other reads, failed reads and hidden skills show no marker', async () => {
	const { home, cwd, skills } = project_fixture();
	write(
		join(skills, 'quiet', 'SKILL.md'),
		'---\ndescription: User only.\ndisable-model-invocation: true\n---\nx',
	);
	write(
		join(skills, 'release', 'SKILL.md'),
		skill('release', 'Cut a release.'),
	);
	const agent = create_agent_source(cwd, () => true, home);

	for (const path of [
		'README.md',
		'.agents/skills/quiet/SKILL.md',
		'.agents/skills/release/notes.md',
	]) {
		const { events } = await read_turn(agent, path);
		expect(skill_names(events), path).toEqual([]);
		expect(events).toContainEqual({
			type: 'read',
			path,
			failed: false,
		});
	}

	const path = '.agents/skills/release/SKILL.md';
	const failed = await read_turn(agent, path, true);
	expect(skill_names(failed.events)).toEqual([]);
	expect(failed.events).toContainEqual({
		type: 'read',
		path,
		failed: true,
	});
});

test('without skills the prompt has no skill list', async () => {
	const { home, cwd } = project_fixture();
	const agent = create_agent_source(cwd, () => true, home);
	const { requests } = await read_turn(agent, 'README.md');
	expect(requests[0].systemPrompt).not.toContain('available_skills');
});
