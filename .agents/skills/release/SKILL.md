---
name: release
# prettier-ignore
description: Use when asked to do or continue a svarness release, prepare or undo a version bump, rehearse, stage, recover or verify a release, its tags, provenance or inventories.
---

# Release svarness

“Let’s do a release” covers the version PR and merge, staging,
verification, tags and GitHub Release assets. The maintainer approves
on npm. Continue without asking between phases. For a single step or a
question, stay within that request.

Use background tasks with `wake: true` for CI, staging, publication
and live checks. Keep the selection, PR, source SHA, run attempt and
stage IDs together. On resume or timeout, reconcile GitHub runs, npm
stages and published versions before retrying only missing work.
Investigate failures. Stop for a scope change, a verification mismatch
or a blocker that needs the maintainer.

## Prepare the version PR

1. Check `git status -sb`, staged and unstaged changes, remote `main`
   and open PRs. Reuse a matching PR or merged bump. Otherwise start a
   clean branch from remote `main`, isolating unrelated work.
2. `pnpm exec changeset status` previews bumps.
   `pnpm exec changeset publish-plan` checks current manifests against
   npm, so it can be empty before versioning. With no Changesets or
   release in progress, finish.
3. [Apply versions](../../../docs/releases.md#apply-versions-and-review)
   with `pnpm run version`. Review manifests, changelogs, consumed
   Changesets and any lockfile or formatting changes. Recheck the
   plan. Select only the resulting `name@version` entries and
   dist-tags. Packages release independently. Open the PR with that
   exact selection.

Follow [commit groups](../commit-groups/SKILL.md) and
[PR checks](../subagent-prs/SKILL.md). For a PR-only request, stop
before merging. Otherwise review the diff, wait for CI, then run
`gh pr merge NUMBER --merge --match-head-commit HEAD_SHA`. Verify the
merge and sync a clean checkout.

## Rehearse or stage

For staging, confirm the reviewed merge SHA is still remote `main`,
required checks passed there and the publish plan matches the
selection. Check `npm stage list` and registry versions for existing
work. Reuse configured staging-only publishers. Consult
[release access](../release-access/SKILL.md) for first setup,
configuration changes or access failures. Handle
[new packages](../../../docs/releases.md#first-release-of-a-new-package)
separately. Never substitute `pnpm run release`: it publishes
directly.

For a dry run alone, use `stage=false` instead of `stage=true` below,
or follow the
[local rehearsal](../../../docs/releases.md#rehearse-npm-staging) in a
disposable checkout. For inventory alone use the
[inventory workflow](../../../.github/workflows/inventory.yml).

For live staging, pass the exact space-separated selection as one
input. The [workflow](../../../.github/workflows/stage.yml) already
[rehearses](../../../tools/checks/staging.ts) the same archives before
staging. Dispatch once:

```sh
gh workflow run stage.yml --ref main -f stage=true -f "packages=$selection"
```

1. Match the run URL, event, branch, SHA and attempt. Check `prepare`
   and each selected job. For a rehearsal confirm staging was skipped.
2. Download that run’s artefact to a private directory. Check the ZIP
   digest when available and `stage-plan.json` against the selection
   and tags. An empty plan verifies no packages.
3. Check each tarball’s manifest, public access, repository, entry
   points, changelog, files and resolved dependencies. Match SHA-512
   to the plan, CycloneDX report and replay lockfile. Verify the
   report revision and clean checkout. For a rehearsal, report and
   stop.
4. Match job receipts to `npm stage list` and
   `npm stage view STAGE_ID` by ID, publisher, version and tag. Run
   `npm stage download STAGE_ID` in a fresh directory per stage.
   Compare bytes with the actual staging run, not a previous
   rehearsal. Wait for npm validation.

## Approval on npm

List the verified versions together. Link the maintainer to
`https://www.npmjs.com/settings/<username>/staged-packages` using
their npm username. They select Approve and complete 2FA. Do not open
a browser for approval, request a code or approve on their behalf.
Stop here for staging alone.

For a full release, watch npm for the exact versions without waiting
for a chat reply. Track pending, failed, rejected and published
versions separately. Only count a version as published when npm serves
it.

## Verify publication

1. Use the original staging run’s plan, archives, inventories and
   lockfiles.
   [Compare](../../../security/inventory.md#verify-a-published-archive)
   registry bytes, integrity and dist-tags with the verified
   selection. Check local and remote Git tags against the run SHA.
   Never move a conflicting tag.
2. [Verify signatures and provenance](../../../docs/releases.md#verify-provenance-after-approval).
   Match the attested subject, SHA-512, repository, workflow, source
   commit and run attempt. Missing provenance is unverified.
3. Compare a clean install with the
   [lockfile replay](../../../security/inventory.md#replay-the-dependency-resolution)
   on the recorded platform. Distinguish installed packages from
   bundled code, build tools and native files. Review licence and
   notice flags. For
   [historical reports](../../../security/inventory.md#historical-reports),
   document instrumentation and require an archive match. For
   verification alone, report findings without writing tags or
   publishing anything.

## Finish the release

1. Push missing annotated `name@version` tags for verified packages at
   the staging SHA, not a later HEAD. Verify remote targets and record
   per-package evidence and exceptions in the verification issue.
2. [Prepare the verified reports](../../../security/inventory.md#record-a-report-after-publication)
   in a fresh directory outside the checkout. Attach only the selected
   `.cdx.json` files, not tarballs, lockfiles or private registry
   data. No inventory commit or second PR is needed.
3. Check for existing GitHub Releases and drafts before creating one.
   Group the CLI and packages shipped alongside it on the CLI tag.
   Without a CLI release, use each package’s own tag and
   `--latest=false`. Use `gh release create` with `--verify-tag` and
   the prepared assets. Use shipped changelogs for highlights and
   upgrades. Link npm, the comparison, staging run, provenance,
   verification and downloads. For an existing release, compare the
   assets first. Upload only missing files. Stop on a mismatch rather
   than replacing an asset.
4. Verify the published URL and tag, Latest for a new stable CLI and
   every public asset against the prepared bytes. Check the
   [live links](../site-deploy/SKILL.md) after the hourly refresh.
   Report versions, release and inventory links and exceptions.

## Undo an accidental local bump

Check active processes, HEAD, reflog, staged files, tags and npm
first. Back up the release-only diff outside the checkout. Restore
only confirmed generated changes, including removed Changesets.
Preserve unrelated hunks and staging. Verify the original plan,
working diff and registry state. A Git restore cannot undo
publication.
