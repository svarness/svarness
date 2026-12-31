import * as v from 'valibot';
import type { API } from 'typescript/sync';

const bundled = v.optional(
	v.union([v.boolean(), v.array(v.string())]),
);

type Targets = string | null | Targets[] | { [key: string]: Targets };

const targets: v.GenericSchema<Targets> = v.lazy(() =>
	v.union([
		v.string(),
		v.null(),
		v.array(targets),
		v.record(v.string(), targets),
	]),
);

const dependency_map = v.optional(v.record(v.string(), v.string()));

export const manifest_schema = v.object({
	name: v.string(),
	exports: v.optional(
		v.union([v.string(), v.record(v.string(), targets)]),
	),
	dependencies: dependency_map,
	devDependencies: dependency_map,
	optionalDependencies: dependency_map,
	peerDependencies: dependency_map,
	bundledDependencies: bundled,
	bundleDependencies: bundled,
	files: v.optional(v.array(v.string())),
	imports: v.optional(targets),
	svarness: v.optional(
		v.object({ extensions: v.optional(v.array(v.string())) }),
	),
});

export type Manifest = v.InferOutput<typeof manifest_schema>;

function string_values(value?: Targets): string[] {
	if (value == null) return [];

	if (typeof value === 'string') return [value];

	return Object.values(value).flatMap(string_values);
}

export function manifest_references(text: string) {
	const pkg = v.parse(manifest_schema, JSON.parse(text));

	const refs = [
		...string_values(pkg.imports),
		...string_values(pkg.exports),
	];

	for (const group of [
		pkg.dependencies,
		pkg.devDependencies,
		pkg.peerDependencies,
		pkg.optionalDependencies,
	]) {
		for (const [name, version] of Object.entries(group ?? {})) {
			refs.push(name);

			if (
				/^(?:workspace:|file:|link:|portal:|npm:|\.\.?\/|\/)/.test(
					version,
				)
			)
				refs.push(version);
		}
	}

	for (const group of [
		pkg.bundleDependencies,
		pkg.bundledDependencies,
	])
		if (Array.isArray(group)) refs.push(...group);

	for (const path of [
		...(pkg.files ?? []),
		...(pkg.svarness?.extensions ?? []),
	])
		refs.push('./' + path);

	return refs;
}

export function config_references(
	api: API,
	file: string,
	text: string,
) {
	const result = api.parseConfigFileTextToJson(file, text);

	if (result.error) throw new Error('Invalid TypeScript config');

	const data = v.parse(
		v.object({
			extends: v.optional(targets),
			references: v.optional(v.array(v.object({ path: v.string() }))),
			compilerOptions: v.optional(
				v.object({
					paths: v.optional(targets),
					baseUrl: v.optional(v.string()),
				}),
			),
		}),
		result.config,
	);

	const options = data.compilerOptions;

	return [
		...string_values(data.extends),
		...(data.references ?? []).map(({ path }) => path),
		...string_values(options?.paths).map(
			(path) => './' + (options?.baseUrl ?? '.') + '/' + path,
		),
	];
}
