#!/usr/bin/env bash
set -euo pipefail

branch=automation/model-catalog
catalog=packages/ai/src/catalog-data.ts
title='Update model prices and token limits from models.dev'
pr=$(gh api --method GET "repos/$GITHUB_REPOSITORY/pulls" \
	-f head="$GITHUB_REPOSITORY_OWNER:$branch" -f base="$GITHUB_REF_NAME" \
	--jq '.[0].number // empty')

cp "$RUNNER_TEMP/proposal/catalog-data.ts" "$catalog"
if git diff --quiet -- "$catalog"; then
	if [[ -n $pr ]]; then
		gh pr close "$pr" --comment 'No applicable catalog changes remain.'
	fi
	exit 0
fi

# One release note per bundled revision, even if several PRs land before release.
note=".changeset/model-catalog-$(git rev-parse --short=12 "HEAD:$catalog").md"
cat > "$note" <<'EOF'
---
'svarness': patch
---

Refresh bundled model prices and token limits from models.dev.
EOF

git add -- "$catalog" "$note"
if ! git rev-parse --verify --quiet "refs/remotes/origin/$branch" >/dev/null ||
	! git diff --cached --quiet "origin/$branch" -- "$catalog" "$note"; then
	git config user.name 'github-actions[bot]'
	git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
	git commit -m "$title" -m "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
	git push --force-with-lease origin "HEAD:refs/heads/$branch"
fi

if [[ -z $pr ]]; then
	gh pr create --base "$GITHUB_REF_NAME" --head "$branch" --title "$title" \
		--body 'Updates existing models only. See the workflow run linked in the commit for the source snapshot and review report. New models, removals and capability changes require separate review.'
fi
