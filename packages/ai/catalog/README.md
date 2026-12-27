# Review models.dev updates

From the repository root, run `pnpm run catalog:review /tmp/catalog`.
[The daily job](../../../.github/workflows/model-catalog.yml) runs the
same comparison. Both produce a summary, a JSON report and the exact
[models.dev v2](https://models.dev/experimental/v2.0/api.json) input.
To replay a report offline, pass the saved `models-dev.json` as the
second argument.

[The comparison](review.ts) covers chat models under bundled
providers. It uses [provider aliases](models-dev.ts) and exact model
IDs. New means absent from the bundled catalog, not newly released.
Missing means absent from this source, not retired. A provider without
a matching feed is reported separately. Authentication, account access
and live endpoint compatibility are not tested by this comparison.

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
existing IDs. An omitted cache rate retains the local rate. It uses
the five-minute write price for duration-based cache writes. Check
other rates, tiers, service modes and template choices against the
source. New models also take the source name and supported text/image
inputs. The generator never deletes entries or imports routes or
credentials.

If the count changes, review the snapshot in
[the catalog test](../src/catalog.test.ts). Run
`pnpm --filter @svarness/ai test` and `pnpm run check`. The CLI uses
the [bundled catalog](../src/catalog.ts); it does not fetch models.dev
at startup.
