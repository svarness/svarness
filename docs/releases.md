---
title: Package releases
tags: [releases, changesets, npm]
aliases: [Publishing svarness]
---

# Package releases

The [CLI](../apps/terminal/package.json),
[AI](../packages/ai/README.md),
[Code Mode](../packages/codemode/README.md) and each package under
`extensions/` release independently from the
[root workspace](../pnpm-workspace.yaml). The
[CLI build](../apps/terminal/build.ts) bundles AI, Code Mode and its
worker. Installing the CLI does not install extensions or require a
separate library release. The repository uses
[Changesets](https://github.com/changesets/changesets): the
[root scripts](../package.json) apply versions and publish, and the
[Changesets configuration](../.changeset/config.json) sets public
access and leaves private packages unversioned and untagged.

## Review release access

The [svarness organisation](https://github.com/svarness) manages
GitHub roles and requires two-factor authentication. Repository
ownership does not grant npm or Cloudflare access. Check each service
when handing over or removing access:

- Merge: review organisation owners, collaborators, teams, installed
  apps and [branch rules](https://github.com/svarness/svarness/rules).
  The required [CI check](../.github/workflows/ci.yml), `ci`, includes
  the extension jobs selected for the change. A second reviewer is not
  required.
- Publish: run `npm whoami`, then
  `npm access list collaborators PACKAGE` and `npm trust list PACKAGE`
  for `svarness`, `@svarness/ai`, `@svarness/codemode` and each
  published package named in `extensions/*/package.json`. Review npm
  teams, tokens and two-factor settings separately. Checking the
  `@svarness` organisation alone misses the unscoped CLI.
- Deploy: a merge to `main` can deploy the
  [site and catalogue](../apps/site/README.md#deploy) without an npm
  release. Check Cloudflare members, Worker permissions, the build
  token and the GitHub app's repository selection. The
  [catalogue refresh](../apps/site/src/worker.ts) also reads npm
  listings independently of deployments.

Keep the account inventory private. When access ends, remove the
relevant roles and publishing grants, revoke obsolete keys and tokens,
and repeat these checks.

## Recover release access

With one maintainer there is no second owner to restore access. Check
that the recovery email works and that each service has a backup
factor or recovery codes stored separately from the primary device.
Keep these out of the repository, issues and build logs.

1. Pause publishing. From a trusted device, recover the affected
   account with its backup method or contact the provider if that
   fails.
2. If compromise is possible, revoke affected sessions and
   credentials. Check for unexpected role, workflow, package, tag and
   deployment changes since the last known good release.
   [Report suspected vulnerabilities privately](https://github.com/svarness/svarness/security/policy).
3. Repeat the access review. Compare the intended commit and CI
   results with the [release plan](#check-the-release) and versions
   already on npm before resuming. Verify the Worker deployment
   against the intended commit independently. Don't publish just to
   test access.

## Prepare release intent

Inspect pending Changesets:

```bash
pnpm exec changeset status
```

Add a Changeset for a user-visible change with `pnpm run changeset`.
Select the packages that changed. For example, a change to
`@svarness/talk` alone does not need a `svarness` bump. Describe the
change, including migration details if behaviour breaks.

## Apply versions and review

Start a release branch from the intended revision of `main`:

```bash
pnpm run version
git diff
git status --short
```

`version` applies pending Changesets to each affected `package.json`
and `CHANGELOG.md`, installs dependencies and runs `pnpm run format`.
Review and commit the changes, including new changelogs. Merge the
release pull request after both checks pass. Before publishing, check
out the reviewed revision on `main` and rerun the release plan.

## Check the release

From the repository root, preview the unpublished versions and pack
them without publishing:

```sh
pnpm exec changeset publish-plan
pnpm exec changeset pack --out-dir "$(mktemp -d)"
```

AI and Code Mode use `pnpm pack` to replace workspace TypeScript
entries with compiled ESM and declarations. Code Mode ships its worker
beside the entry point. The
[inventory](../scripts/release-inventory.ts) counts `quickjs-wasi` as
an installed dependency, not a bundled one.

Each extension builds its JavaScript entry during `prepack`. See the
[extension checks](https://github.com/svarness/svarness/blob/main/extensions/README.md)
for testing against a packed CLI.

For a bill of materials and licence inventory,
[inspect the packed release](../security/inventory.md). Compare
tarball integrity before using a report as evidence for a published
version.

## Check the CLI

`pnpm run build` writes `apps/terminal/dist/` (see
[build.ts](../apps/terminal/build.ts)) and copies the root README and
LICENSE into `apps/terminal/`. To check what would be published and
that it runs outside the workspace:

```bash
pnpm run build
cd apps/terminal
pnpm pack --dry-run
pnpm pack --pack-destination /tmp/svarness-pack
mkdir /tmp/svarness-try && cd /tmp/svarness-try
npm init -y && npm install /tmp/svarness-pack/svarness-*.tgz
npx svarness --help
SVARNESS_DB_PATH=:memory: npx svarness --smoke
```

Packing runs `pack.ts` around it (`prepack` and `postpack` in
[the package's scripts](../apps/terminal/package.json)): the private
host packages are bundled into `dist/`, so they are left out of the
published `package.json`, then the file is restored.

The hidden [`--smoke` flag](../apps/terminal/src/smoke.ts) runs tour
steps 1, 3, 4, 5 and 9 headlessly, then loads the observability
dashboard script and stylesheet. It prints an `OK` line for each check
and exits 0 on success.

## Rehearse npm staging

The [stage workflow](../.github/workflows/stage.yml) is manual. A
push, merge or tag never dispatches it. It defaults to a dry run. It
does not change package versions, commit, tag or approve a release.
Use [npm stage](https://docs.npmjs.com/cli/v11/commands/npm-stage/)
with npm 11.15 or newer. Check the npm CLI available on the runner.

From the reviewed checkout with workspace dependencies installed:

```sh
out=$(mktemp -d)
pnpm exec changeset publish-plan --output "$out/plan.json"
node tools/checks/staging.ts "$out/plan.json" "$out/release"
cat "$out/release/stage-plan.json"
```

The [preparation script](../tools/checks/staging.ts) only runs
`npm stage publish --dry-run`. It uses the current manifest versions,
not unapplied changesets. An empty plan is normal after publication.
To preview pending bumps before merging, run `pnpm run version` in a
disposable checkout first. Never stage from that rehearsal checkout.

In GitHub Actions, select _Rehearse or stage npm releases_, leave
`stage` unchecked and run on the revision to inspect. Leave `packages`
blank for all pending versions, or specify space-separated exact
`name@version` entries from the plan. The same list can be passed as
one quoted third argument to the local script. Tag-only entries are
not publishable. Each selected package is packed once by the
[inventory builder](../scripts/release-inventory.ts). The dry run
checks npm's package identity and SHA-512 against those bytes.
Download the run artefact for the tarballs, inventories, installation
lockfiles and `stage-plan.json`. A dry run does not test OIDC or sign
provenance.

## First release of a new package

[npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/) needs
an existing package. For a new name, an authorised maintainer can
[stage the reviewed archive](https://docs.npmjs.com/staged-publishing/)
locally with
`npm stage publish FILE.tgz --ignore-scripts --access=public --tag=latest`.
This creates a public `0.0.0-stage` placeholder. Verify the staged
bytes against the rehearsal before approving. A local stage does not
provide GitHub Actions provenance. Set up the trusted publisher for
subsequent releases.

## Stage for manual approval

This path needs separate owner approval and configuration before first
use. Keep the [local release](#publish) path separate: running
`pnpm run release` publishes directly, not to staging.

1. The repository owner sets up the GitHub environment `npm-stage` for
   the reviewed `main` branch only. The npm owner configures a
   [trusted publisher](https://docs.npmjs.com/trusted-publishers/) on
   each participating package independently, including the unscoped
   CLI: GitHub Actions, repository `svarness/svarness`, workflow
   filename `stage.yml`, environment `npm-stage`. Allow staging only,
   not direct publishing or dist-tag management. Check with
   `npm trust list PACKAGE`. Do not add an npm token to Actions.
2. After the version PR merges, confirm the intended `main` SHA and
   successful required checks. Run the workflow on `main` with `stage`
   checked and explicit `name@version` entries. This run packs and
   rehearses again. Inspect this run’s evidence, not an earlier build.
   Only the separate staging job gets OIDC permission. It does not
   check out code or install dependencies. It checks the downloaded
   archive digest before requesting staging with provenance.
3. The authorised npm maintainer uses `npm stage list` and
   `npm stage view STAGE_ID` to check the package, version, publisher
   and dist-tag. Run `npm stage download STAGE_ID` in an empty folder.
   Compare `openssl dgst -sha512 -binary FILE.tgz | openssl base64 -A`
   with the value after `sha512-` in that run’s plan. Inspect the
   contents before approving. To go live, the maintainer explicitly
   approves the selected stage with 2FA on npm or with
   `npm stage approve STAGE_ID`. CI never approves it.
4. For each approved release, verify the registry archive against the
   plan. Create the annotated `PACKAGE@VERSION` Git tag at the exact
   workflow SHA, not a later `main`, then
   [attach the verified report to the GitHub Release](../security/inventory.md#record-a-report-after-publication).
   Staging is independent of the local Changesets publish command, so
   it does not create Git tags.

If the run is interrupted, check npm for already staged or published
versions before retrying. Reject unwanted stages with
`npm stage reject STAGE_ID`. Retry only the missing versions. For an
unexpected publisher or archive, stop and follow
[release access recovery](#recover-release-access) before resuming.

## Verify provenance after approval

For each published version, compare
`npm view PACKAGE@VERSION dist.integrity` with the approved plan and
inspect `npm view PACKAGE@VERSION dist.attestations --json`. Install
that exact version in a fresh, disposable npm project with
`--ignore-scripts`, then run `npm audit signatures`. In the verified
provenance statement check the subject SHA-512 against the downloaded
tarball, the repository against
`https://github.com/svarness/svarness`, the workflow against
`.github/workflows/stage.yml` and the source commit against the
reviewed GitHub run SHA. Record the version, run link, registry
evidence and result in
[#875](https://github.com/svarness/svarness/issues/875). If provenance
is absent or mismatched, report it as unverified. A matching checksum
or registry signature alone is not provenance.

## Publish

The owner publishes locally after an interactive npm login:

```bash
npm login
npm whoami
pnpm run release
```

`release` checks for unstaged and staged changes to tracked files,
builds the CLI and runs `changeset publish`. This publishes every
unpublished public workspace version, not just packages named in the
latest Changeset. Run it after reviewing and committing the versions.

Publishing creates a local `<package-name>@<version>` tag for each
release. The script does not push commits or tags or create a GitHub
Release. Once npm serves the new version,
[attach the verified reports](../security/inventory.md#record-a-report-after-publication)
to the GitHub Release. A candidate report alone is not release
evidence.
