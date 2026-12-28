import { execFile, spawn } from 'node:child_process';
import { lstat, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import type {
	ExtensionKeyEvent,
	ExtensionView,
	HarnessApi,
	ViewContext,
	ViewNode,
} from 'svarness';

type GitRunner = (args: readonly string[]) => Promise<string>;

type ChangedFile = {
	path: string;
	x: string;
	y: string;
	status: string;
};

type Pane = 'files' | 'diff' | 'message';

type GitState = {
	api: HarnessApi;
	cwd: string;
	git: GitRunner;
	branch: string;
	branches: string[];
	files: ChangedFile[];
	selected: string | undefined;
	diff: string;
	loading: boolean;
	busy: boolean;
	error: string | undefined;
	draft: string;
	view: ViewContext | undefined;
	pane: Pane;
	refresh_id: number;
};

function error_text(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

function git_command(api: HarnessApi, cwd: string): GitRunner {
	return (args) =>
		new Promise((resolve, reject) => {
			const child = execFile(
				'git',
				[...args],
				{
					cwd,
					env: api.helpers.process_env({
						base: 'workspace',
						set: { GIT_TERMINAL_PROMPT: '0' },
					}),
					encoding: 'utf8',
					maxBuffer: 32 * 1024 * 1024,
				},
				(error, stdout, stderr) => {
					if (error)
						reject(new Error(String(stderr).trim() || error.message));
					else resolve(String(stdout));
				},
			);

			child.on('error', reject);
		});
}

function git_input(
	api: HarnessApi,
	cwd: string,
	args: readonly string[],
	input: string,
) {
	return new Promise<void>((resolve, reject) => {
		const child = spawn('git', [...args], {
			cwd,
			env: api.helpers.process_env({
				base: 'workspace',
				set: { GIT_TERMINAL_PROMPT: '0' },
			}),
			stdio: ['pipe', 'ignore', 'pipe'],
		});

		let stderr = '';
		child.stderr.setEncoding('utf8');
		child.stderr.on('data', (chunk: string) => {
			stderr += chunk;
		});
		child.once('error', reject);
		child.once('close', (code) => {
			if (code === 0) resolve();
			else
				reject(
					new Error(
						stderr.trim() ||
							`git exited with code ${code ?? 'unknown'}`,
					),
				);
		});
		child.stdin.end(input);
	});
}

function parse_status(output: string) {
	const tokens = output.split('\0');
	let branch = '';
	const files: ChangedFile[] = [];

	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];

		if (!token) continue;

		if (token.startsWith('## ')) {
			branch = token.slice(3).split('...')[0] || '(detached)';
			continue;
		}

		if (token.length < 4 || token[2] !== ' ') continue;
		const x = token[0];
		const y = token[1];
		const path = token.slice(3);

		// Porcelain -z puts the destination path first for renames and copies.
		if (x === 'R' || x === 'C') index++;
		files.push({ path, x, y, status: x + y });
	}

	return { branch: branch || '(no branch)', files };
}

function selected_file(state: GitState) {
	return state.files.find((file) => file.path === state.selected);
}

function literal_path(path: string) {
	return `:(literal)${path}`;
}

async function file_diff(
	state: GitState,
	file: ChangedFile | undefined,
) {
	if (!file) return '';
	const path_args = ['--', literal_path(file.path)];
	const sections: string[] = [];

	try {
		const staged = await state.git([
			'diff',
			'--no-ext-diff',
			'--cached',
			...path_args,
		]);

		if (staged) sections.push('STAGED\n' + staged);
	} catch {
		/* A missing index is normal in a new repository. */
	}

	try {
		const unstaged = await state.git([
			'diff',
			'--no-ext-diff',
			...path_args,
		]);

		if (unstaged) sections.push('UNSTAGED\n' + unstaged);
	} catch {
		/* Git diff has no output for an absent path. */
	}

	if (sections.length) return sections.join('\n');

	if (file.x === '?' && file.y === '?') {
		try {
			const full_path = join(state.cwd, file.path);
			const info = await lstat(full_path);

			if (info.isSymbolicLink())
				return `UNTRACKED SYMLINK\n${file.path}\n→ ${await readlink(full_path)}`;

			if (!info.isFile())
				return `UNTRACKED SPECIAL FILE\n${file.path}`;
			const bytes = await readFile(full_path);

			if (bytes.includes(0))
				return `UNTRACKED BINARY\n${file.path}\nBinary file (${bytes.length} bytes)`;

			return `UNTRACKED\n${file.path}\n${bytes
				.toString('utf8')
				.split('\n')
				.map((line) => '+' + line)
				.join('\n')}`;
		} catch (error) {
			return `Unable to read ${file.path}: ${error_text(error)}`;
		}
	}

	try {
		const head = await state.git([
			'diff',
			'--no-ext-diff',
			'HEAD',
			...path_args,
		]);

		return head || 'No diff available.';
	} catch (error) {
		return `Unable to load diff: ${error_text(error)}`;
	}
}

function file_button(state: GitState, file: ChangedFile): ViewNode {
	return {
		type: 'button',
		id: `file:${file.path}`,
		label: `${file.status} ${file.path}`,
		selected: state.selected === file.path,
		on_press: () => select_file(state, file.path),
	};
}

function select_file(state: GitState, path: string) {
	state.selected = path;
	state.pane = 'files';
	state.diff = '';
	void refresh_data(state);
}

function visible_files(state: GitState, context: ViewContext) {
	const narrow = context.width < 90;

	const height = narrow
		? Math.floor(context.height * 0.42)
		: context.height;

	const branches = Math.min(
		state.branches.length,
		Math.floor(height / 4),
	);

	const count = Math.max(1, height - branches - 4);

	const selected = Math.max(
		0,
		state.files.findIndex((file) => file.path === state.selected),
	);

	const start = Math.max(
		0,
		Math.min(
			selected - Math.floor(count / 2),
			state.files.length - count,
		),
	);

	return {
		files: state.files.slice(start, start + count),
		position: state.files.length
			? selected + 1 + ' of ' + state.files.length
			: '',
		branches,
		narrow,
	};
}

function render_view(
	state: GitState,
	context: ViewContext,
): ViewNode {
	const visible = visible_files(state, context);

	const file_children: ViewNode[] = [
		{
			type: 'text',
			content: 'Changed files  ' + visible.position,
			tone: 'muted',
		},
		...(visible.files.length
			? visible.files.map((file) => file_button(state, file))
			: [
					{
						type: 'text' as const,
						content: state.loading ? 'Loading…' : 'No changed files.',
						tone: 'muted' as const,
					},
				]),
	];

	const left: ViewNode = {
		type: 'column',
		id: 'files-pane',
		width: context.width < 90 ? '100%' : '35%',
		height: context.width < 90 ? '42%' : '100%',
		grow: context.width < 90 ? undefined : 0,
		border: visible.narrow ? ['bottom'] : ['right'],
		children: [
			{
				type: 'text',
				content: `Branch: ${state.branch}`,
				bold: true,
			},
			...(state.branches.length
				? [
						{
							type: 'scroll' as const,
							id: 'branches',
							height: visible.branches,
							children: state.branches.map((branch) => ({
								type: 'text' as const,
								content: `${branch === state.branch ? '●' : ' '} ${branch}`,
								bold: branch === state.branch,
							})),
						},
					]
				: []),
			{ type: 'divider' },
			...file_children,
		],
	};

	const right: ViewNode = {
		type: 'column',
		id: 'detail-pane',
		height: context.width < 90 ? '58%' : '100%',
		grow: 1,
		gap: visible.narrow ? 0 : 1,
		padding: visible.narrow ? 0 : 1,
		children: [
			{
				type: 'text',
				content: selected_file(state)?.path || 'File diff',
				bold: true,
			},
			{
				type: 'scroll',
				id: 'diff',
				grow: 1,
				children: [
					{
						type: 'code',
						content:
							state.diff ||
							(state.loading ? 'Loading…' : 'Select a changed file.'),
						language: 'diff',
					},
				],
			},
			{
				type: 'composer',
				id: 'message',
				title: 'Commit message',
				placeholder: 'Commit staged changes',
				value: state.draft,
				submit_key: 'ctrl+enter',
				on_input(text) {
					state.draft = text;
				},
				on_submit() {
					void commit(state);
				},
			},
			...(state.error
				? [
						{
							type: 'text' as const,
							content: `Error: ${state.error}`,
							tone: 'danger' as const,
						},
					]
				: []),
			{
				type: 'text',
				content: `${state.busy ? 'Working…   ' : ''}Tab files → diff → message   Shift+Tab back   ↑↓ files   Space stage   Ctrl+Enter commit   Esc close`,
				tone: 'muted',
			},
		],
	};

	if (context.width < 90)
		return {
			type: 'column',
			height: '100%',
			children: [left, right],
		};

	return {
		type: 'row',
		gap: 1,
		height: '100%',
		children: [left, right],
	};
}

async function refresh_data(state: GitState) {
	const context = state.view;

	if (!context || context.signal.aborted) return;
	const id = ++state.refresh_id;
	state.loading = true;
	state.error = undefined;
	context.refresh();

	try {
		const root = (
			await state.git(['rev-parse', '--show-toplevel'])
		).trim();

		if (id !== state.refresh_id || context.signal.aborted) return;

		if (root && root !== state.cwd) {
			state.cwd = root;
			state.git = git_command(state.api, root);
		}

		const [status_output, branch_output] = await Promise.all([
			state.git([
				'status',
				'--short',
				'--branch',
				'--untracked-files=all',
				'-z',
			]),
			state.git([
				'for-each-ref',
				'--format=%(refname:short)',
				'refs/heads',
			]),
		]);

		if (id !== state.refresh_id || context.signal.aborted) return;
		const status = parse_status(status_output);
		state.branch = status.branch;
		state.branches = branch_output
			.split('\n')
			.map((branch) => branch.trim())
			.filter(Boolean);
		state.files = status.files;

		if (!state.files.some((file) => file.path === state.selected))
			state.selected = state.files[0]?.path;
		const diff = await file_diff(state, selected_file(state));

		if (id !== state.refresh_id || context.signal.aborted) return;
		state.diff = diff;
		state.loading = false;

		if (state.pane === 'files' && state.selected)
			context.focus(`file:${state.selected}`);
	} catch (error) {
		if (id !== state.refresh_id || context.signal.aborted) return;
		state.loading = false;
		state.error = error_text(error);
		state.diff = '';
	}

	context.refresh();
}

async function stage(state: GitState) {
	const file = selected_file(state);

	if (!file || state.busy) return;
	state.busy = true;
	state.error = undefined;
	state.view?.refresh();

	try {
		await state.git(['add', '--', literal_path(file.path)]);
		await refresh_data(state);
	} catch (error) {
		state.error = error_text(error);
		state.view?.refresh();
	} finally {
		state.busy = false;
		state.view?.refresh();
	}
}

async function commit(state: GitState) {
	if (state.busy || !state.draft.trim()) {
		if (!state.draft.trim()) state.error = 'Enter a commit message.';
		state.view?.refresh();

		return;
	}

	state.busy = true;
	state.error = undefined;
	state.view?.refresh();

	try {
		const message = state.draft;
		await git_input(
			state.api,
			state.cwd,
			['commit', '--file=-'],
			message,
		);

		if (state.draft === message) state.draft = '';
		await refresh_data(state);
	} catch (error) {
		state.error = error_text(error);
		state.view?.refresh();
	} finally {
		state.busy = false;
		state.view?.refresh();
	}
}

function key_handler(
	state: GitState,
	key: ExtensionKeyEvent,
	view: ViewContext,
) {
	if (key.kind !== 'press' && key.kind !== 'repeat') return false;

	if (view.focused === 'message' || view.focused === 'diff')
		state.pane = view.focused;

	if (key.name === 'tab') {
		const panes: readonly Pane[] = ['files', 'diff', 'message'];
		const current = panes.indexOf(state.pane);
		state.pane =
			panes[
				(current + (key.shift ? -1 : 1) + panes.length) % panes.length
			];

		const target =
			state.pane === 'files'
				? state.selected
					? `file:${state.selected}`
					: 'files-pane'
				: state.pane;

		view.focus(target);

		return true;
	}

	if (key.name === 'up' || key.name === 'down') {
		if (state.pane !== 'files' || !state.files.length) return false;

		const current = Math.max(
			0,
			state.files.findIndex((file) => file.path === state.selected),
		);

		const next = Math.max(
			0,
			Math.min(
				state.files.length - 1,
				current + (key.name === 'down' ? 1 : -1),
			),
		);

		const file = state.files[next];
		state.selected = file.path;
		state.diff = '';
		view.focus(`file:${file.path}`);
		void refresh_data(state);

		return true;
	}

	if (
		key.name === 'space' &&
		state.pane === 'files' &&
		view.focused ===
			(state.selected ? `file:${state.selected}` : undefined)
	) {
		void stage(state);

		return true;
	}

	if (key.ctrl && (key.name === 'enter' || key.name === 'return')) {
		void commit(state);

		return true;
	}

	return false;
}

function git_view(api: HarnessApi): ExtensionView {
	const state: GitState = {
		api,
		cwd: api.cwd,
		git: git_command(api, api.cwd),
		branch: '(loading)',
		branches: [],
		files: [],
		selected: undefined,
		diff: '',
		loading: true,
		busy: false,
		error: undefined,
		draft: '',
		view: undefined,
		pane: 'files',
		refresh_id: 0,
	};

	return {
		title: 'Git',
		frame: false,
		get tab_title() {
			return state.selected ? `Git • ${state.selected}` : 'Git';
		},
		mount(context) {
			state.view = context;
			void refresh_data(state);

			return () => {
				state.view = undefined;
				state.refresh_id++;
			};
		},
		render(context) {
			return render_view(state, context);
		},
		on_key(key, context) {
			return key_handler(state, key, context);
		},
	};
}

export default function register(api: HarnessApi) {
	api.register_command({
		name: 'git',
		description: 'Review, stage and commit Git changes',
		run: (_args, ctx) =>
			ctx.ui.view
				? ctx.ui.view(git_view(api))
				: 'Git needs an interactive terminal.',
	});

	if (!api.interactive) return;
	api.register_tool({
		name: 'open_git',
		description:
			'Open the interactive Git view for the user to review current changes, stage files and commit. Opening it makes no changes. Waits until the user closes the view.',
		parameters: {
			type: 'object',
			properties: {},
			additionalProperties: false,
		},
		checked: true,
		async run(_, signal) {
			const { view } = api.ui(signal);

			if (!view)
				return {
					is_error: true,
					text: 'Git needs an interactive terminal.',
				};
			await view(git_view(api));

			return { text: 'Git view closed.' };
		},
	});
}
