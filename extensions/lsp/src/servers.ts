import { existsSync, readFileSync, realpathSync } from 'node:fs';
import {
	dirname,
	extname,
	isAbsolute,
	join,
	relative,
	sep,
} from 'node:path';

type ServerConfig = {
	language: string;
	command: string;
	args: readonly string[];
	install_hint: string;
};

const servers: readonly ServerConfig[] = [
	{
		language: 'typescript',
		command: 'typescript-language-server',
		args: ['--stdio'],
		install_hint:
			'Install TypeScript 7 in the project, or for older projects run npm install -g typescript-language-server.',
	},
	{
		language: 'svelte',
		command: 'svelteserver',
		args: ['--stdio'],
		install_hint:
			'Install it with: npm install -g svelte-language-server',
	},
	{
		language: 'python',
		command: 'pyright-langserver',
		args: ['--stdio'],
		install_hint: 'Install it with: npm install -g pyright',
	},
	{
		language: 'go',
		command: 'gopls',
		args: ['serve'],
		install_hint:
			'Install it with: go install golang.org/x/tools/gopls@latest',
	},
	{
		language: 'rust',
		command: 'rust-analyzer',
		args: [],
		install_hint:
			'Install rust-analyzer and put it on PATH (rustup component add rust-analyzer).',
	},
];

const language_ids = new Map([
	['.ts', 'typescript'],
	['.mts', 'typescript'],
	['.cts', 'typescript'],
	['.tsx', 'typescriptreact'],
	['.js', 'javascript'],
	['.mjs', 'javascript'],
	['.cjs', 'javascript'],
	['.jsx', 'javascriptreact'],
	['.svelte', 'svelte'],
	['.py', 'python'],
	['.go', 'go'],
	['.rs', 'rust'],
]);

const server_languages: ReadonlyMap<string, string> = new Map(
	[...language_ids].map(([extension, id]) => [
		extension,
		id.startsWith('typescript') || id.startsWith('javascript')
			? 'typescript'
			: id,
	]),
);

const workspace_markers = [
	'svelte.config.js',
	'svelte.config.ts',
	'tsconfig.json',
	'jsconfig.json',
	'package.json',
	'pyproject.toml',
	'Cargo.toml',
	'go.mod',
];

const extension_of = (file: string) => extname(file).toLowerCase();

export const language_of = (file: string) =>
	server_languages.get(extension_of(file));

export const language_id_of = (file: string) =>
	language_ids.get(extension_of(file)) ?? 'plaintext';

function* project_directories(start: string, cwd: string) {
	for (let dir = start; ; dir = dirname(dir)) {
		yield dir;

		if (dir === cwd || dirname(dir) === dir) return;
	}
}

function native_typescript(root: string, cwd: string) {
	// Don't skip a project's older compiler in favour of a hoisted one.
	const pkg = project_directories(root, cwd)
		.map((dir) => join(dir, 'node_modules', 'typescript'))
		.find((dir) => existsSync(join(dir, 'package.json')));

	if (!pkg) return;

	try {
		const manifest = readFileSync(join(pkg, 'package.json'), 'utf8');
		const { version } = JSON.parse(manifest);
		const tsc = join(pkg, 'bin', 'tsc');

		if (Number.parseInt(version, 10) >= 7 && existsSync(tsc))
			return tsc;
	} catch {
		// Unreadable package metadata: use the server on PATH.
	}
}

export function server_for(
	language: string,
	root: string,
	trusted_cwd?: string,
): ServerConfig | undefined {
	if (language === 'typescript' && trusted_cwd) {
		const tsc = native_typescript(root, trusted_cwd);

		if (tsc)
			return {
				language,
				command: process.execPath,
				args: [tsc, '--lsp', '--stdio'],
				install_hint: 'Check the project’s TypeScript installation.',
			};
	}

	return servers.find((server) => server.language === language);
}

export function workspace_file(file: string, cwd: string) {
	const local = (path: string) =>
		path !== '..' &&
		!path.startsWith(`..${sep}`) &&
		!isAbsolute(path);

	return (
		local(relative(cwd, file)) &&
		(!existsSync(file) ||
			local(relative(realpathSync(cwd), realpathSync(file))))
	);
}

export function workspace_root(file: string, cwd: string) {
	if (!workspace_file(file, cwd)) return cwd;

	return (
		project_directories(dirname(file), cwd).find((dir) =>
			workspace_markers.some((m) => existsSync(join(dir, m))),
		) ?? cwd
	);
}
