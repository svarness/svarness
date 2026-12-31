import { existsSync, readFileSync, readdirSync } from 'node:fs';
import {
	dirname,
	isAbsolute,
	relative,
	resolve,
	sep,
} from 'node:path';
import { API } from 'typescript/sync';
import * as v from 'valibot';
import { extension_issues } from './extension/boundaries.ts';
import {
	external_violation,
	is_runtime_builtin,
	package_of,
} from './externals.ts';
import {
	source_files,
	test_file,
	type BoundaryIssue,
} from './files.ts';
import { manifest_schema, type Manifest } from './manifests.ts';

export type { Manifest } from './manifests.ts';

import { package_policy, type PackagePolicy } from './policy.ts';
import {
	region_imports,
	script_regions,
	type SourceImport,
} from './source.ts';

const policies = new Map<string, PackagePolicy>(
	Object.entries(package_policy),
);

type Package = {
	path: string;
	manifest: Manifest;
};

function load_package(path: string): Package {
	return {
		path,
		manifest: v.parse(
			manifest_schema,
			JSON.parse(readFileSync(resolve(path, 'package.json'), 'utf8')),
		),
	};
}

const package_groups = ['apps', 'packages'];

function packages_in(root: string) {
	const packages = [load_package(root)];

	for (const group of package_groups) {
		const path = resolve(root, group);

		if (!existsSync(path)) continue;

		for (const entry of readdirSync(path, { withFileTypes: true })) {
			const directory = resolve(path, entry.name);

			if (
				entry.isDirectory() &&
				existsSync(resolve(directory, 'package.json'))
			) {
				packages.push(load_package(directory));
			}
		}
	}

	return packages;
}

function within(directory: string, file: string) {
	const path = relative(directory, file);

	return (
		path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
	);
}

function private_app(
	root: string,
	target: Package,
	policy?: PackagePolicy,
) {
	return (
		within(resolve(root, 'apps'), target.path) &&
		!policy?.apps?.includes(target.manifest.name)
	);
}

function public_entrypoint(manifest: Manifest, subpath: string) {
	const entries = manifest.exports;

	if (!entries) return false;

	if (typeof entries === 'string') return subpath === '.';
	const keys = Object.keys(entries);

	if (!keys.some((key) => key.startsWith('.')))
		return subpath === '.';

	return keys.some((key) => {
		const wildcard = key.indexOf('*');

		return wildcard < 0
			? key === subpath
			: subpath.startsWith(key.slice(0, wildcard)) &&
					subpath.endsWith(key.slice(wildcard + 1));
	});
}

function dependency_issues(
	context: PackageContext,
	manifest_file: string,
): BoundaryIssue[] {
	const { found, packages, policy, dependencies, production } =
		context;

	const importer = found.manifest.name;
	const issues: BoundaryIssue[] = [];

	for (const name of Object.keys(dependencies)) {
		if (packages.has(name)) {
			if (policy && !policy.packages.includes(name))
				issues.push({
					file: manifest_file,
					line: 1,
					message: `${importer} must not depend on ${name}.`,
				});

			continue;
		}

		const external = external_violation(
			importer,
			name,
			Object.hasOwn(production, name) ? policy : undefined,
		);

		if (external) {
			issues.push({
				file: manifest_file,
				line: 1,
				message: external,
			});
		}
	}

	return issues;
}

type PackageContext = {
	root: string;
	found: Package;
	packages: ReadonlyMap<string, Package>;
	policy: PackagePolicy | undefined;
	production: Record<string, string>;
	dependencies: Record<string, string>;
};

type Report = (line: number, message: string) => void;

function workspace_import_issues(
	context: PackageContext,
	specifier: string,
): string[] {
	const { root, found, packages, policy, dependencies } = context;
	const { manifest } = found;
	const allowed = policy?.packages;
	const issues: string[] = [];
	const parts = specifier.split('/');
	const name = parts.slice(0, 2).join('/');
	const target = packages.get(name);

	if (!target) return [`Unknown package ${name}.`];

	if (private_app(root, target, policy))
		issues.push('Application packages are not package APIs.');

	if (name !== manifest.name && !(name in dependencies))
		issues.push(
			`Declare ${name} in ${manifest.name}'s dependencies.`,
		);

	if (allowed && name !== manifest.name && !allowed.includes(name))
		issues.push(`${manifest.name} must not import ${name}.`);

	const subpath =
		parts.length === 2 ? '.' : './' + parts.slice(2).join('/');

	if (!public_entrypoint(target.manifest, subpath))
		issues.push(`${specifier} is not a public package export.`);

	return issues;
}

function check_imports(
	context: PackageContext,
	file: string,
	imports: { specifier: string; line: number }[],
	report: Report,
) {
	const { policy, found } = context;
	const production_policy = test_file.test(file) ? undefined : policy;

	for (const { specifier, line } of imports) {
		if (specifier.startsWith('.')) {
			const target = resolve(dirname(file), specifier);

			if (!within(found.path, target))
				report(
					line,
					'Cross-package source import; use a public package entrypoint.',
				);
			continue;
		}

		if (is_runtime_builtin(specifier)) {
			if (production_policy?.runtime_agnostic)
				report(
					line,
					`${found.manifest.name} is runtime-agnostic; it must not import ${specifier}.`,
				);
			continue;
		}

		if (!specifier.startsWith('@svarness/')) {
			const external = external_violation(
				found.manifest.name,
				package_of(specifier),
				production_policy,
			);

			if (external) report(line, external);
			continue;
		}

		for (const message of workspace_import_issues(context, specifier))
			report(line, message);
	}
}

function package_files(root: string, path: string) {
	if (path !== root) return source_files(path);

	return [
		...source_files(resolve(root, 'tools')),
		...source_files(resolve(root, 'scripts')),
		...readdirSync(root)
			.filter((name) => name.endsWith('.config.ts'))
			.map((name) => resolve(root, name)),
	];
}

type Inspected = {
	imports: Map<string, SourceImport[]>;
	issues: BoundaryIssue[];
};

function inspect_file(
	api: API,
	context: PackageContext,
	file: string,
	into: Inspected,
) {
	const name = relative(context.root, file);

	const report: Report = (line, message) => {
		into.issues.push({ file: name, line, message });
	};

	const text = readFileSync(file, 'utf8');
	let imports;

	try {
		imports = region_imports(script_regions(api, file, text));
		into.imports.set(name, imports);
	} catch (error) {
		report(1, `Could not parse imports: ${String(error)}`);

		return;
	}

	check_imports(
		context,
		file,
		imports.filter((entry) => !entry.asset),
		report,
	);
}

export function inspect_boundaries(root: string) {
	using api = new API();
	const listed = packages_in(root);

	const packages = new Map(
		listed.map((found) => [found.manifest.name, found]),
	);

	const inspected: Inspected = {
		imports: new Map(),
		issues: [],
	};

	let source_count = 0;

	for (const found of listed) {
		const { manifest, path } = found;
		const policy = policies.get(manifest.name);

		const manifest_file = relative(
			root,
			resolve(path, 'package.json'),
		);

		if (!policy) {
			inspected.issues.push({
				file: manifest_file,
				line: 1,
				message: `${manifest.name} has no boundary policy; add it to tools/checks/policy.ts.`,
			});
		}

		const production = {
			...manifest.dependencies,
			...manifest.optionalDependencies,
			...manifest.peerDependencies,
		};

		const context: PackageContext = {
			root,
			found,
			packages,
			policy,
			production,
			dependencies: { ...production, ...manifest.devDependencies },
		};

		inspected.issues.push(
			...dependency_issues(context, manifest_file),
		);

		for (const file of package_files(root, path)) {
			source_count++;
			inspect_file(api, context, file, inspected);
		}
	}

	const { issues } = inspected;
	issues.push(...extension_issues(api, root, inspected.imports));

	return { issues, source_count };
}
