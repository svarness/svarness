import { argv_schema, case_schema } from '@svarness/eval-case';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import * as v from 'valibot';

export type EvalCheck = { name: string; argv: readonly string[] };

export type ExpandCase = (
	root: string,
	text: string,
) => { input: unknown; template?: string } | undefined;

export type CaseStart =
	| { kind: 'fixture'; dir: string; template?: string }
	| { kind: 'base'; commit: string; patch?: string };

export type EvalCase = {
	name: string;
	dir: string;
	start: CaseStart;
	prompt: string;
	setup: readonly (readonly string[])[];
	checks: readonly EvalCheck[];
};

const defaults_schema = v.object({
	setup: v.optional(v.array(argv_schema), []),
});

async function load_defaults(root: string) {
	const file = join(root, 'defaults.json');

	if (!(await stat(file).catch(() => undefined))?.isFile())
		return { setup: [] };

	const text = await readFile(file, 'utf8');

	const parsed = v.safeParse(defaults_schema, JSON.parse(text));

	if (!parsed.success)
		throw new Error(
			`defaults.json: ${parsed.issues.map((i) => i.message).join('; ')}`,
		);

	return parsed.output;
}

const is_directory = async (path: string) =>
	(await stat(path).catch(() => undefined))?.isDirectory() ?? false;

async function case_start(
	dir: string,
	name: string,
	base: v.InferOutput<typeof case_schema>['base'],
): Promise<CaseStart> {
	const fixture = join(dir, 'fixture');
	const has_fixture = await is_directory(fixture);

	if (has_fixture && base)
		throw new Error(
			`${name}: has both fixture/ and "base"; a case has one.`,
		);

	if (base) {
		const patch = base.patch && join(dir, base.patch);

		if (
			patch &&
			!(await stat(patch).catch(() => undefined))?.isFile()
		)
			throw new Error(`${name}: patch ${base.patch} is not a file.`);

		return {
			kind: 'base',
			commit: base.commit,
			...(patch && { patch }),
		};
	}

	if (!has_fixture)
		throw new Error(`${name}: has no fixture/ and no "base".`);

	return { kind: 'fixture', dir: fixture };
}

async function load_case(
	root: string,
	name: string,
	defaults: v.InferOutput<typeof defaults_schema>,
	expand?: ExpandCase,
) {
	const dir = join(root, name);

	const text = await readFile(join(dir, 'case.json'), 'utf8');

	const { input, template } = expand?.(root, text) ?? {
		input: JSON.parse(text),
	};

	const parsed = v.safeParse(case_schema, input);

	if (!parsed.success)
		throw new Error(
			`${name}/case.json: ${parsed.issues.map((i) => i.message).join('; ')}`,
		);

	const { base, ...rest } = parsed.output;
	const start = await case_start(dir, name, base);

	if (start.kind === 'fixture' && template) start.template = template;

	const names = parsed.output.checks.map((c) => c.name);

	if (new Set(names).size !== names.length)
		throw new Error(`${name}/case.json: check names must differ.`);

	return {
		name,
		dir,
		start,
		...rest,
		setup: [...defaults.setup, ...rest.setup],
	} satisfies EvalCase;
}

export async function load_cases(
	root: string,
	only?: readonly string[],
	expand?: ExpandCase,
): Promise<EvalCase[]> {
	const entries = await readdir(root, { withFileTypes: true });

	const names = entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.filter((name) => !only?.length || only.includes(name))
		.sort();

	const missing = (only ?? []).filter(
		(name) => !names.includes(name),
	);

	if (missing.length)
		throw new Error(`No such case: ${missing.join(', ')}.`);

	if (!names.length) throw new Error(`No cases in ${root}.`);

	const defaults = await load_defaults(root);

	return Promise.all(
		names.map((name) => load_case(root, name, defaults, expand)),
	);
}
