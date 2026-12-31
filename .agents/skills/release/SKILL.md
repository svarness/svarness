---
name: release
# prettier-ignore
description: Use when doing or verifying a svarness release, managing release access, checking a svarness.com deployment, or handling security response and enterprise review evidence.
---

# Release, deployment and security operations

"Let's do a release" covers the version PR and merge, staging,
verification, tags and GitHub Release assets (the maintainer approves
on npm). Continue without asking between phases; for a single step or
question, stay within that request. Stop on a scope change,
verification mismatch or blocker needing the maintainer.

## Prepare and stage a release

1. Check `git status -sb`, remote `main`, open PRs and
   `pnpm exec changeset status` / `pnpm exec changeset publish-plan`.
   Reuse a matching PR or merged bump, or branch cleanly from remote
   `main`. With no pending Changesets or release in progress, stop.
2. Apply versions with `pnpm run version`
   ([guide](../../../docs/releases.md#apply-versions-and-review)).
   Review manifests, changelogs, consumed Changesets and lockfile
   changes, select only the resulting `name@version` entries and
   dist-tags, and open/merge the version PR following
   [git-and-github](../git-and-github/SKILL.md)
   (`gh pr merge NUMBER --merge --match-head-commit HEAD_SHA`).
3. Confirm the merge SHA is remote `main` with green required checks,
   check `npm stage list` and registry versions, and never substitute
   `pnpm run release` (it publishes directly). For a dry run use
   `stage=false` or the
   [local rehearsal](../../../docs/releases.md#rehearse-npm-staging);
   for inventory alone use
   [inventory.yml](../../../.github/workflows/inventory.yml).
4. Dispatch live staging once with the exact space-separated
   selection:

   ```sh
   gh workflow run stage.yml --ref main -f stage=true -f "packages=$selection"
   ```

   Match the run URL, SHA and attempt, download the artefact to a
   private directory, verify `stage-plan.json`, tarballs, SHA-512
   digests, CycloneDX reports and replay lockfiles, then match
   `npm stage list` / `npm stage view STAGE_ID` and compare
   `npm stage download STAGE_ID` bytes with the staging run.

5. List verified versions and link the maintainer to
   `https://www.npmjs.com/settings/<username>/staged-packages` for
   manual 2FA approval (never open a browser or approve for them). For
   a full release, watch npm until each exact version is served.

## Verify and finish publication

1. Compare published registry bytes, integrity, dist-tags,
   [signatures/provenance](../../../docs/releases.md#verify-provenance-after-approval),
   Git tags and a clean
   [lockfile replay](../../../security/inventory.md#replay-the-dependency-resolution)
   against the staging run's verified artefacts. Never move a
   conflicting tag.
2. Push missing annotated `name@version` tags at the staging SHA (not
   a later HEAD). Prepare verified `.cdx.json` reports in a fresh
   directory outside the checkout (never attach tarballs, lockfiles or
   private registry data).
3. Create or update the GitHub Release
   (`gh release create --verify-tag`, grouping CLI + accompanying
   packages on the CLI tag, or `--latest=false` for standalone
   packages). Verify the public URL, Latest flag, asset bytes and live
   site links after the hourly refresh.
4. To undo an accidental local bump, inspect HEAD/reflog/npm first,
   back up the release-only diff outside the checkout, and restore
   only confirmed generated files.

## Release access and recovery

- Start with
  [release access](../../../docs/releases.md#review-release-access).
  Verify identity, repository, GitHub org policies
  (`svarness/.github`), branch rules vs actual CI jobs, npm trusted
  publishers (stage-only, no direct publish/dist-tag grants) and
  Cloudflare deploy access separately.
- Keep private account details and 2FA codes out of logs/issues; the
  owner completes challenges directly. Follow
  [recovery](../../../docs/releases.md#recover-release-access) for
  access loss.

## Website deployment

1. Match the merged commit SHA to the Cloudflare Workers Builds check
   (green GitHub CI does not prove a deploy). Compare
   [deployment notes](../../../apps/site/README.md#deploy) and
   [wrangler.jsonc](../../../wrangler.jsonc) with live settings before
   any authorised reconnect, and re-verify both production and preview
   tabs after restoring.
2. Verify on the next real merge: fetch https://svarness.com/ signed
   out, check `/api/extensions` separately from static assets, and
   verify `/security/inventory` + `/api/inventories` download bytes
   match the GitHub Release assets after the hourly refresh.

## Security alerts and enterprise review

- **Dependency alerts & incidents:** Use
  [private reporting](../../../security/response.md#report-privately)
  for sensitive findings (fictional report for rehearsals, never
  invent response times). Separate Dependabot alerts from Renovate
  (`renovate.json`), repeat the
  [coverage comparison](../../../security/response.md#coverage-check)
  at the current SHA, and publish only sanitised outcomes after
  verifying replacement bytes and deploys.
- **Enterprise review & pilots:** Start from
  [security/README.md](../../../security/README.md) in a disposable
  profile with synthetic data and no extensions, following
  [data-flows.md](../../../security/data-flows.md#reproduce-the-offline-comparison),
  [threat-model.md](../../../security/threat-model.md),
  [local-data.md](../../../security/local-data.md),
  [activity.md](../../../security/activity.md) and
  [pilot.md](../../../security/pilot.md). Record product version,
  archive integrity and evidence revision separately; keep rehearsals
  distinct from independent acceptance and v1 go/no-go decisions
  (#890).
