# Review models.dev updates

From the repository root, run `pnpm run catalog:review /tmp/catalog`.
[The daily job](../../../.github/workflows/model-catalog.yml) runs the
same comparison. Both save a summary, a report, a selection and the
exact [models.dev v2](https://models.dev/experimental/v2.0/api.json)
input. To replay a report offline, pass the saved `models-dev.json` as
the second argument.

The daily job opens or updates one PR for price and token limit
changes to bundled models. To reproduce the diff locally, run
`pnpm run catalog:apply /tmp/catalog/models-dev.json /tmp/catalog/selection.json`.

## Compare reviews

`pnpm run catalog:review /tmp/today --previous /tmp/yesterday/report.json`
compares each finding with the previous report. The daily job caches
the last successful report. A cache miss produces a full review. The
summary highlights new and changed findings; `report.json` retains the
full comparison, including recurring and resolved differences. A
single model can have several findings.

To acknowledge a deliberate difference, copy its `key` and
`fingerprint` from `report.json` into the `accepted` array in
[delta-accepted.json](delta-accepted.json) and add a `reason`. The
[comparison](delta.ts) counts exact matches separately. If either side
of a reviewed field changes, the decision appears under `delta.stale`
and no longer hides that finding. Use `--accepted <path>` to test a
selection locally.

[The comparison](review.ts) covers chat models under bundled
providers. It uses [provider aliases](models-dev.ts) and exact model
IDs. A candidate is absent from the bundled catalog, not necessarily
newly released. Missing means absent from this source, not retired. A
provider without a matching feed is reported separately.
Authentication, account access and live endpoint compatibility are not
tested by this comparison.

## Apply selected entries

Save a JSON array like this as `/tmp/selection.json`. For a new ID,
choose a local sibling from the same provider whose API, input limits,
thinking levels and compatibility settings fit the new model.

```json
[
	{
		"provider": "fireworks",
		"id": "accounts/fireworks/models/deepseek-v4p1-flash-1214",
		"template": "accounts/fireworks/models/deepseek-v4p1-flash-1017"
	}
]
```

```sh
pnpm run catalog:apply /tmp/catalog/models-dev.json /tmp/selection.json
git diff -- packages/ai/src/catalog-data.ts
```

[The generator](apply.ts) updates limits and simple text prices for
existing IDs. An omitted cache rate retains the local rate. New models
cannot inherit an unstated nonzero cache rate or a conflicting set of
reasoning levels. The generator uses the five-minute write price for
duration-based cache writes. Check other rates, tiers, service modes
and template choices against the source. New models also take the
source name and supported text/image inputs. The generator never
deletes entries or imports routes or credentials.

It writes [the catalog](../src/catalog-data.ts) as shared profiles
plus rows. Each profile is the transport and capability configuration
a row shares, keyed by a digest of its content, so inserting a row
never renumbers the others. [profiles.ts](profiles.ts) resolves the
generated tables and refuses to write a file unless the models come
back byte for byte.

If the count changes, review the snapshot in
[the catalog test](../src/catalog.test.ts). Run
`pnpm --filter @svarness/ai test` and `pnpm run check`. The
[compatibility tests](../src/compatibility.test.ts) exercise every
bundled chat model with synthetic responses, not live provider
accounts. The CLI uses the [bundled catalog](../src/catalog.ts); it
does not fetch models.dev at startup.
