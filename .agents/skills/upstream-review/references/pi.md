# Review Pi changes

Read [the comparison map](pi.json). It records the starting commit,
source paths and intentional differences. Compare behaviour, not
package versions.

## Establish the range

Compare the recorded commit with the requested revision or, by
default, the latest published release. Report both commits.

```sh
map=.agents/skills/upstream-review/references/pi.json
repo=$(jq -r .repository "$map")
base=$(jq -r .baseline.commit "$map")
tag=$(gh api "repos/$repo/releases/latest" --jq .tag_name)
head=$(gh api "repos/$repo/commits/$tag" --jq .sha)
gh api "repos/$repo/compare/$base...$head" \
  --jq '.status, .total_commits, (.files[]? | [.status, .previous_filename, .filename] | @tsv)'
```

If the revisions match, report no release changes. If the base is not
an ancestor, the response reaches GitHub's 300-file limit, or a patch
is missing, compare the two trees in a temporary checkout instead. Use
`git diff --name-status -M` before filtering paths, so a move out of a
watched directory is visible. If a revision or diff cannot be
verified, report the missing coverage rather than a clean review.

Follow moved helpers and upstream tests. Treat Pi as reference code,
not a dependency to install. For summaries compare both initial and
follow-up requests, not just prompt wording.

Only advance the map after an accepted full review. Record the tag and
SHA together, update moved paths and link unresolved findings. A
review of one area does not advance the shared baseline.
