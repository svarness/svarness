import { isBuiltin } from 'node:module';
import type { PackagePolicy } from './policy.ts';

export function is_runtime_builtin(specifier: string) {
	return isBuiltin(specifier);
}

export function package_of(specifier: string) {
	const parts = specifier.split('/');

	return specifier.startsWith('@')
		? parts.slice(0, 2).join('/')
		: parts[0];
}

export function external_violation(
	importer: string,
	name: string,
	production_policy: PackagePolicy | undefined,
) {
	if (production_policy?.no_external_dependencies)
		return `${importer} must not use external package ${name} in production.`;

	return undefined;
}
