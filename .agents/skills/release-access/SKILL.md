---
name: release-access
# prettier-ignore
description: Use when reviewing or changing svarness organisation ownership, release access, recovery, branch protection or npm trusted publishers.
---

# Review access separately for each service

Start with
[release access](../../../docs/releases.md#review-release-access).
Check the active identity, intended repository and existing settings
before changing anything. Distinguish verification from permission to
change access. Keep private account details out of issues and logs.
The owner enters sign-in challenges and 2FA directly with the
provider.

## GitHub ownership and governance

- Before a requested transfer, verify source admin rights, repository
  ID, target ownership, name availability and affected integrations.
  After transfer, verify the same ID, visibility, main commit, access,
  redirects, issues, PRs and tags. Update remotes and check fetch.
  Search for the old owner in manifests, docs, raw URLs, badges, site
  and build output. Recheck [deployment](../site-deploy/SKILL.md) and
  publishing identities. GitHub ownership does not transfer npm
  rights.
- Check organisation profile and shared policies in
  [svarness/.github](https://github.com/svarness/.github). Verify the
  rendered profile and effective repository policies, not just files.
- Before requiring 2FA, review affected members and outside
  collaborators. Verify owner access afterwards. Check effective
  branch rules against the actual
  [CI jobs](../../../.github/workflows/ci.yml), including skipped jobs
  and bypasses. Required checks are not reviewer approval.

## Publishing and recovery

- Inventory npm collaborators, teams, tokens and trusted publishers
  separately. Derive names from `apps/terminal/package.json`,
  `packages/ai/package.json`, `packages/codemode/package.json` and
  `extensions/*/package.json`. Include the unscoped CLI. Review
  Cloudflare deploy access separately from GitHub and npm.
- For an approved setup, compare the protected GitHub environment,
  allowed branch and package settings with
  [the workflow](../../../.github/workflows/stage.yml) and
  [npm setup](../../../docs/releases.md#stage-for-manual-approval).
  Confirm stage-only access without direct publish or dist-tag grants.
  Read back each saved connection. Note pending validation and the
  actual deadline shown by npm. A saved setting is not a successful
  release. Do not publish to test it.
- Ask only whether backup access exists, never for the codes. Follow
  [recovery](../../../docs/releases.md#recover-release-access) for
  access loss. Distinguish owner confirmation from a live recovery
  test.
