import { createHash } from 'node:crypto';
import {
	resolve_catalog,
	type CatalogDataEntry,
	type CatalogSpecEntry,
	type ClassifierProfile,
	type GatewayDetails,
	type ModelProfile,
} from '../src/catalog-data.ts';
import type { ClassifierModel, Model } from '../src/types.ts';

/**
 * The line in catalog-data.ts where generated output starts. Everything
 * above it is hand-written; everything from it down is regenerated.
 */
export const generated_marker =
	'// Generated below by pnpm catalog:apply from the reviewed catalog.';

/** Generated profile tables and the rows that reference them. */
export type BuiltCatalog = {
	model_profiles: Record<string, ModelProfile>;
	classifier_profiles: Record<string, ClassifierProfile>;
	spec: CatalogSpecEntry[];
};

type Chat = Model & GatewayDetails;

type Classifier = ClassifierModel & GatewayDetails;

// A row keeps its identity, limits and prices. Every other field is shared
// configuration, so it becomes the row's profile.
function model_parts(model: Chat) {
	const { id, name, cost, contextWindow, maxTokens, ...profile } =
		model;

	return {
		row: { cost, contextWindow, id, maxTokens, name },
		profile,
	};
}

function classifier_parts(classifier: Classifier) {
	const { id, name, cost, contextWindow, ...profile } = classifier;

	return { row: { cost, contextWindow, id, name }, profile };
}

// A profile keeps its key when rows are inserted, reordered or removed,
// because the key is a digest of the configuration, not a position.
function profile_key(
	profile: ModelProfile | ClassifierProfile,
): string {
	const digest = createHash('sha256')
		.update(JSON.stringify(profile))
		.digest('hex');

	return `p${digest.slice(0, 10)}`;
}

function intern<T extends ModelProfile | ClassifierProfile>(
	profile: T,
	table: Record<string, T>,
) {
	const key = profile_key(profile);

	if (Object.hasOwn(table, key)) {
		if (JSON.stringify(table[key]) !== JSON.stringify(profile))
			throw new Error(`Two profiles share the key ${key}`);

		return key;
	}

	table[key] = profile;

	return key;
}

/** Split a resolved catalog into profile tables and referencing rows. */
export function build_catalog(
	catalog: readonly CatalogDataEntry[],
): BuiltCatalog {
	const model_profiles: Record<string, ModelProfile> = {};
	const classifier_profiles: Record<string, ClassifierProfile> = {};

	const spec = catalog.map((entry) => {
		const { models, ...provider } = entry.provider;

		return {
			provider: structuredClone(provider),
			models: models.map((model) => {
				const { row, profile } = model_parts(model);

				return { ...row, profile: intern(profile, model_profiles) };
			}),
			classifiers: entry.classifiers.map((classifier) => {
				const { row, profile } = classifier_parts(classifier);

				return {
					...row,
					profile: intern(profile, classifier_profiles),
				};
			}),
			env_keys: [...entry.env_keys],
		};
	});

	return { model_profiles, classifier_profiles, spec };
}

// The comment above a profile says where it points, not what it costs, so
// inserting rows never rewrites it.
function note<T extends ModelProfile | ClassifierProfile>(
	profile: T,
	groups: readonly (keyof T)[],
): string {
	const present = groups.filter(
		(group) => profile[group] !== undefined,
	);

	const host = profile.baseUrl
		.replace(/^[a-z]+:\/\//u, '')
		.split('/')[0];

	return [profile.api, host, ...present].join(' ');
}

function table_lines<T extends ModelProfile | ClassifierProfile>(
	table: Record<string, T>,
	name: string,
	owner: string,
	groups: readonly (keyof T)[],
): string[] {
	const lines = [`const ${name} = {`];

	for (const key of Object.keys(table).sort()) {
		const profile = table[key];

		lines.push(`\t// ${note(profile, groups)}`);
		lines.push(`\t${key}: ${JSON.stringify(profile)},`);
	}

	lines.push(`} satisfies Record<string, ${owner}>;`, '');

	return lines;
}

/** The generated part of catalog-data.ts: tables, rows and the export. */
export function render_catalog_body(built: BuiltCatalog): string {
	const lines = [generated_marker, ''];

	lines.push(
		...table_lines(
			built.model_profiles,
			'model_profiles',
			'ModelProfile',
			[
				'compat',
				'headers',
				'inputLimits',
				'promptCache',
				'providers',
				'thinkingLevelMap',
			],
		),
		...table_lines(
			built.classifier_profiles,
			'classifier_profiles',
			'ClassifierProfile',
			['compat', 'headers', 'inputLimits', 'providers'],
		),
		`const catalog_spec: readonly CatalogSpecEntry[] = ${JSON.stringify(built.spec)};`,
		'',
		'export const catalog_data: readonly CatalogDataEntry[] =',
		'\tresolve_catalog(catalog_spec, model_profiles, classifier_profiles);',
	);

	return `${lines.join('\n')}\n`;
}

/**
 * Resolve the generated profiles back into models and compare with the
 * catalog the generator was given. A dropped field changes this text.
 */
export function assert_round_trip(
	catalog: readonly CatalogDataEntry[],
	built: BuiltCatalog,
) {
	const resolved = resolve_catalog(
		built.spec,
		built.model_profiles,
		built.classifier_profiles,
	);

	if (JSON.stringify(resolved) !== JSON.stringify(catalog))
		throw new Error(
			'Generated profiles do not reproduce the catalog byte for byte',
		);
}

/** Replace the generated part of catalog-data.ts with fresh output. */
export function render_catalog_data_file(
	current: string,
	catalog: readonly CatalogDataEntry[],
): string {
	const start = current.indexOf(generated_marker);

	if (start < 0)
		throw new Error(
			`Missing "${generated_marker}" in catalog-data.ts`,
		);

	const built = build_catalog(catalog);

	assert_round_trip(catalog, built);

	return current.slice(0, start) + render_catalog_body(built);
}
