# Review models.dev

Use the requested
[daily run](https://github.com/svarness/svarness/actions/workflows/model-catalog.yml)
or fetch a fresh snapshot from the repository root:

```sh
out=$(mktemp -d)
pnpm run catalog:review "$out"
```

For a saved run, replay its `models-dev.json` against the current
checkout. Use the
[catalogue guide](../../../../packages/ai/catalog/README.md) for
replay, comparison with a previous report and accepted differences.

Read `report.json` for exact before and after values. Separate simple
price and token limit changes from model additions, missing IDs and
capability changes. Count distinct provider/model pairs separately
from field findings. Check disputed values and retirements against
[provider sources](providers.md). Missing from the feed is not proof
of retirement.

For a requested update, build a selection from the reviewed IDs and
apply it to the same snapshot using the guide. The generator updates
prices and limits together: check the entire diff for each ID,
including accepted differences. Run `pnpm --filter @svarness/ai test`
and repeat the review against the saved feed to verify the changes.
