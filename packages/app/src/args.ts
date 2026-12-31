import { thinking_values } from '@svarness/domain';
import { parse_model_id, type lookup_docs } from '@svarness/model';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { package_spec } from './extensions/package/spec.ts';

export const usage = `Usage:
  svarness [options] [--] [prompt ...]
  svarness --list-models          list models by provider/model
  svarness --demo                 offline guided tour
  svarness docs [terms ...]       list or search offline docs
  svarness docs --page PAGE[#HEADING]
                                  read a page or section (svarness docs --help)
  svarness eval verify|run|compare ...
                                  test models and workflows (svarness eval --help)
  svarness -v, --version          show the version
  svarness -h, --help             show this help

Extension packages (personal by default; --project uses the workspace):
  svarness install npm:name[@exact-version] [--project]
  svarness remove npm:name [--project]
  svarness update [npm:name] [--project]
  svarness list [--project]
  Names may be scoped, e.g. npm:@scope/name@1.2.3.

Options:
  --workspace DIR                 work in DIR instead of the current directory
  --approve | --no-approve        trust the workspace or not for this run
  -e, --extension FILE            load an extension for this run (repeatable)
  --model provider/model          choose the model for this session
  --thinking LEVEL                ${thinking_values.join(', ')}
  -r, --resume [id]               resume by id, or pick interactively without an id
  --no-session                    don't save the session (cannot resume)
  -p, --print                     print the reply and exit
  --mode text|json                choose the output format (implies --print)
  --max-cost USD                  stop once session cost reaches USD

A prompt starts the conversation. Use -- before a prompt starting with -
or a command name, e.g. svarness -- list recent changes.
Piping input implies --print. With a prompt, --print, --model or --thinking,
--resume requires an explicit session id instead of opening the picker.

The assistant reads and edits files and runs commands in the workspace.
Edits apply immediately and show as diffs; /undo reverts a turn's edits.
Project extensions load only in trusted folders (/trust).`;

const docs_usage = `Usage:
  svarness docs                     list offline documentation pages
  svarness docs [--] terms ...      search sections by relevance
  svarness docs --page PAGE[#HEADING]
                                    read a page or section
  svarness docs -h, --help          show this help

Examples:
  svarness docs "command line prompts"
  svarness docs -- --demo
  svarness docs --page getting-started#command-line-prompts`;

export type LiveLaunch = {
	kind: 'live';
	cwd: string;
	approve?: boolean;
	extensions: string[];
	prompt?: string;
	print?: boolean;
	mode?: 'text' | 'json';
	model?: string;
	thinking?: (typeof thinking_values)[number];
	max_cost?: number;
	no_session?: boolean;
	resume?: string | true;
};

const package_actions = [
	'install',
	'remove',
	'update',
	'list',
] as const;

export type PackageLaunch = {
	kind: 'packages';
	cwd: string;
	project: boolean;
	action: (typeof package_actions)[number];
	name?: string;
	version?: string;
};

type Launch =
	| { kind: 'demo' }
	| { kind: 'help'; text?: string }
	| { kind: 'docs'; input: Parameters<typeof lookup_docs>[0] }
	| { kind: 'smoke' }
	| { kind: 'version' }
	| { kind: 'list-models' }
	| { kind: 'eval'; args: string[] }
	| PackageLaunch
	| LiveLaunch;

function docs_launch(args: string[]): Launch {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			help: { type: 'boolean', short: 'h' },
			page: { type: 'string', multiple: true },
		},
	});

	if (values.help) return { kind: 'help', text: docs_usage };

	if (values.page) {
		const [page] = values.page;

		if (!page.trim() || values.page.length > 1 || positionals.length)
			throw new Error(
				`Use --page with one page or section and no search terms.\n\n${docs_usage}`,
			);

		return { kind: 'docs', input: { page } };
	}

	return {
		kind: 'docs',
		input: positionals.length
			? { query: positionals.join(' ') }
			: { page: '' },
	};
}

function package_launch(
	action: PackageLaunch['action'],
	cwd: string,
	project: boolean,
	words: string[],
): PackageLaunch {
	const launch: PackageLaunch = {
		kind: 'packages',
		cwd,
		project,
		action,
	};

	if (!words.length) {
		if (action === 'list' || action === 'update') return launch;
		throw new Error(usage);
	}

	if (action === 'list' || words.length > 1) throw new Error(usage);

	const spec = package_spec(words[0]);

	if (spec.version && action !== 'install') throw new Error(usage);

	return { ...launch, ...spec };
}

function standalone(arg: string): Launch | undefined {
	if (arg === '--help' || arg === '-h') return { kind: 'help' };

	if (arg === '--version' || arg === '-v') return { kind: 'version' };

	if (arg === '--list-models') return { kind: 'list-models' };

	if (arg === '--demo') return { kind: 'demo' };

	if (arg === '--smoke') return { kind: 'smoke' };
}

function required(flag: string, value?: string) {
	if (!value?.trim() || value.startsWith('-'))
		throw new Error(`Missing value for ${flag}.\n\n${usage}`);

	return value;
}

export function parse_launch(args: string[], cwd: string): Launch {
	if (args[0] === 'eval')
		return { kind: 'eval', args: args.slice(1) };

	const live: LiveLaunch = {
		kind: 'live',
		cwd,
		approve: undefined,
		extensions: [],
	};

	const words: string[] = [];
	let launch: Launch | undefined;
	let action: PackageLaunch['action'] | undefined;
	let project = false;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];

		if (arg === '--workspace') {
			live.cwd = resolve(live.cwd, required(arg, args[++i]));
			continue;
		}

		if (!launch && arg === '--project') {
			project = true;
			continue;
		}

		if (action) {
			words.push(arg);
			continue;
		}

		if (!launch && !project && arg === 'docs')
			return docs_launch(args.slice(i + 1));

		if (!launch)
			action = package_actions.find((name) => name === arg);

		if (action) continue;

		if (launch && launch.kind !== 'live') throw new Error(usage);

		launch ??= standalone(arg) ?? live;

		if (launch.kind !== 'live') continue;

		if (arg === '--') {
			if (!args[i + 1]) throw new Error(usage);
			words.push(...args.slice(i + 1));
			break;
		}

		if (arg === '-e' || arg === '--extension')
			live.extensions.push(required(arg, args[++i]));
		else if (arg === '--approve' || arg === '--no-approve') {
			const value = arg === '--approve';

			if (live.approve === !value) throw new Error(usage);
			live.approve = value;
		} else if (arg === '-p' || arg === '--print') live.print = true;
		else if (arg === '--mode') {
			const mode = required(arg, args[++i]);

			if (mode !== 'text' && mode !== 'json') throw new Error(usage);

			live.mode = mode;
			live.print = true;
		} else if (arg === '--model')
			live.model = launch_model(required(arg, args[++i]));
		else if (arg === '--thinking') {
			const level = required(arg, args[++i]);
			live.thinking = thinking_values.find((v) => v === level);

			if (!live.thinking) throw new Error(usage);
		} else if (arg === '--max-cost')
			live.max_cost = launch_max_cost(required(arg, args[++i]));
		else if (arg === '-r' || arg === '--resume') {
			if (live.resume) throw new Error(usage);
			const next = args[i + 1];
			live.resume =
				next === undefined || next.startsWith('-')
					? true
					: required(arg, args[++i]);
		} else if (arg === '--no-session') live.no_session = true;
		else if (arg.startsWith('-')) throw new Error(usage);
		else words.push(arg);
	}

	if (action) return package_launch(action, live.cwd, project, words);

	if (project) throw new Error(usage);

	if (launch && launch.kind !== 'live') return launch;

	return live_launch(live, words);
}

function launch_model(model: string) {
	if (!parse_model_id(model)) throw new Error(usage);

	return model;
}

function launch_max_cost(raw: string) {
	const value = Number(raw);

	if (!Number.isFinite(value) || value <= 0) throw new Error(usage);

	return value;
}

function live_launch(live: LiveLaunch, words: string[]) {
	if (words.length) live.prompt = words.join(' ');

	if (live.resume && live.no_session) throw new Error(usage);

	if (
		live.resume === true &&
		(live.print || words.length || live.model || live.thinking)
	)
		throw new Error(usage);

	return live;
}
