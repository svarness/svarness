import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	catalog_data,
	resolve_catalog,
} from '../src/catalog-data.ts';
import { catalog } from '../src/catalog.ts';
import {
	build_catalog,
	generated_marker,
	render_catalog_data_file,
} from './profiles.ts';

void test('regenerating the catalog preserves all resolved data and produces the same output', () => {
	const { spec, model_profiles, classifier_profiles } =
		build_catalog(catalog_data);

	const resolved = resolve_catalog(
		spec,
		model_profiles,
		classifier_profiles,
	);

	assert.equal(
		JSON.stringify(resolved),
		JSON.stringify(catalog_data),
	);

	const first = render_catalog_data_file(
		generated_marker,
		catalog_data,
	);

	assert.equal(render_catalog_data_file(first, resolved), first);
});

void test('profile keys depend on configuration, not prices, row order or model IDs', () => {
	const entry = structuredClone(catalog_data[0]);
	const model = entry.provider.models[0];
	const key = build_catalog([entry]).spec[0].models[0].profile;
	entry.provider.models = [
		{
			...model,
			id: 'another-route',
			baseUrl: 'https://extra.invalid',
		},
		{ ...model, id: 'cheaper', cost: { ...model.cost, input: 0 } },
		model,
	];

	const { spec, model_profiles, classifier_profiles } = build_catalog(
		[entry],
	);

	const [different, cheaper, original] = spec[0].models;
	assert.notEqual(different.profile, key);
	assert.equal(cheaper.profile, key);
	assert.equal(original.profile, key);
	delete model_profiles[key];
	assert.throws(
		() => resolve_catalog(spec, model_profiles, classifier_profiles),
		/Unknown catalog profile/,
	);
});

void test('two runtime models sharing a profile never share mutable configuration', () => {
	const { spec } = build_catalog(catalog_data);
	const runtime = catalog();

	for (const [index, entry] of spec.entries()) {
		const groups = Map.groupBy(entry.models, (row) => row.profile);
		const pair = [...groups.values()].find((rows) => rows.length > 1);

		if (!pair) continue;
		const models = runtime[index].provider.getModels();

		const [a, b] = pair.map(
			(row) => models[entry.models.indexOf(row)],
		);

		assert.deepEqual(a.input, b.input);
		assert.notEqual(a.input, b.input);

		if (a.compat) assert.notEqual(a.compat, b.compat);

		return;
	}

	assert.fail('No shared model profiles');
});
