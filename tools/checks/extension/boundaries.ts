import { readFileSync } from 'node:fs';
import {
	basename,
	dirname,
	isAbsolute,
	relative,
	resolve,
} from 'node:path';
import { fileURLToPath } from 'node:url';
import type { API } from 'typescript/sync';
import * as v from 'valibot';
import { package_of } from '../externals.ts';
import {
	boundary_files,
	extension_directories,
	extension_package,
	type BoundaryIssue,
} from '../files.ts';
import {
	config_references,
	manifest_references,
} from '../manifests.ts';
import {
	region_imports,
	script_regions,
	type SourceImport,
} from '../source.ts';

function violation(
	root: string,
	file: string,
	raw: string,
	names: ReadonlyMap<string, string>,
) {
	const owner = extension_package(file);

	const ref = raw
		.replaceAll('\\', '/')
		.replace(/^(?:file:|link:|portal:)(?!\/\/)/, '');

	if (
		ref.startsWith('.') ||
		isAbsolute(ref) ||
		ref.startsWith('file://')
	) {
		const target = resolve(
			root,
			dirname(file),
			ref.startsWith('file://') ? fileURLToPath(ref) : ref,
		);

		const path = relative(root, target);

		if (owner && path !== owner && extension_package(path) !== owner)
			return 'Extension paths must stay inside their package';

		if (
			!owner &&
			(path === 'extensions' || path.startsWith('extensions/'))
		)
			return 'The host must not import or bundle extension source';

		return;
	}

	const name = package_of(
		ref.replace(/^npm:/, '').replace(/(?!^)@[^/]*$/, ''),
	);

	if (owner) {
		if (ref.startsWith('workspace:'))
			return 'Extensions cannot use workspace dependencies';

		if (name.startsWith('@svarness/') || ref.startsWith('svarness/'))
			return 'Extensions must use the public svarness API';
	}

	if (names.has(name) && names.get(name) !== owner)
		return 'Extension packages are independent; do not import, depend on or bundle them';
}

function references(
	api: API,
	root: string,
	file: string,
): SourceImport[] {
	const absolute = resolve(root, file);
	const text = readFileSync(absolute, 'utf8');

	if (!file.endsWith('.json')) {
		return region_imports(script_regions(api, absolute, text));
	}

	const paths =
		basename(file) === 'package.json'
			? manifest_references(text)
			: config_references(api, file, text);

	return paths.map((specifier) => ({ specifier, line: 1 }));
}

export function extension_issues(
	api: API,
	root: string,
	collected: ReadonlyMap<string, SourceImport[]>,
) {
	const names = new Map<string, string>();
	const issues: BoundaryIssue[] = [];
	const dirs = extension_directories(root);

	for (const dir of dirs) {
		const file = `${dir}/package.json`;

		try {
			const text = readFileSync(resolve(root, file), 'utf8');

			const { name } = v.parse(
				v.object({ name: v.pipe(v.string(), v.nonEmpty()) }),
				JSON.parse(text),
			);

			names.set(name, dir);
		} catch {
			issues.push({
				file,
				line: 1,
				message:
					'An independent extension needs a package.json with a name.',
			});
		}
	}

	for (const file of boundary_files(root)) {
		try {
			const imports =
				collected.get(file) ?? references(api, root, file);

			for (const { specifier, line } of imports) {
				const problem = violation(root, file, specifier, names);

				if (problem)
					issues.push({
						file,
						line,
						message: problem + ': ' + specifier,
					});
			}
		} catch (error) {
			issues.push({
				file,
				line: 1,
				message:
					'Cannot check extension boundaries: ' + String(error),
			});
		}
	}

	return issues;
}
