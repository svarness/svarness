# Release inventories

[Download the reports](https://svarness.com/security/inventory) or
[browse GitHub Release assets](https://github.com/svarness/svarness/releases).
Each CycloneDX 1.5 report covers one npm archive and the dependencies
observed on one platform. The licence inventory is part of the JSON,
not a separate attestation.

## Verify a published archive

From the repository root with npm, jq and OpenSSL, choose the report
for your exact version. This example downloads the package without
installing or executing it. The SHA-512 covers the tarball, not the
report.

```sh
(
  set -eu
  d=$(mktemp -d)
  trap 'rm -rf -- "$d"' EXIT
  report="$d/svarness-0.26.0-linux-x64.cdx.json"
  curl -fsSL https://github.com/svarness/svarness/releases/download/svarness%400.26.0/svarness-0.26.0-linux-x64.cdx.json -o "$report"
  spec=$(jq -r '.metadata.component | .name + "@" + .version' "$report")
  expected=$(jq -r '.metadata.properties[] | select(.name=="svarness:integrity").value' "$report")
  revision=$(jq -r '.metadata.properties[] | select(.name=="svarness:revision").value' "$report")
  test "$(git rev-parse "refs/tags/$spec^{commit}")" = "$revision"
  cd "$d"
  test "$(npm view "$spec" dist.integrity)" = "$expected"
  archive=$(npm pack --ignore-scripts --silent "$spec")
  actual="sha512-$(openssl dgst -sha512 -binary "$archive" | openssl base64 -A)"
  test "$actual" = "$expected"
  echo "Matched $spec"
)
```

Fetch the release tag first if your checkout lacks it. If any check
fails, do not use the report for that release. Matching bytes do not
identify the builder. Check
`npm view PACKAGE@VERSION dist.attestations --json` and run
`npm audit signatures` in a disposable registry installation. Verify
the attested repository, workflow and revision separately. Do not
infer provenance from a valid registry signature. See
[post-approval verification](../docs/releases.md#verify-provenance-after-approval)
for the expected workflow and source. A staging rehearsal is not proof
that npm published an attestation.

## Release 0.26.0

The
[staging run](https://github.com/svarness/svarness/actions/runs/52285942279)
at
[8cf8a272](https://github.com/svarness/svarness/commit/8cf8a27294bf98ad6f1e1db8e86ad1d2c84b2af4)
produced the Linux x64 reports for
[CLI 0.26.0](https://github.com/svarness/svarness/releases/download/svarness%400.26.0/svarness-0.26.0-linux-x64.cdx.json),
[Agents 0.3.6](https://github.com/svarness/svarness/releases/download/svarness%400.26.0/%40svarness-agents-0.3.6-linux-x64.cdx.json)
and
[Talk 0.3.0](https://github.com/svarness/svarness/releases/download/svarness%400.26.0/%40svarness-talk-0.3.0-linux-x64.cdx.json).
The
[verification record](https://github.com/svarness/svarness/issues/875#issuecomment-8149018616)
covers npm signatures, provenance and dependency resolution. The CLI
has the same five licence and notice flags as [0.24.0](#release-0240).
Neither extension has review flags.

## Release 0.25.0

The
[staging run](https://github.com/svarness/svarness/actions/runs/52178512919)
at
[190263b6](https://github.com/svarness/svarness/commit/190263b63f573011589e244e9a8a98482a79ef38)
produced the
[CLI 0.25.0 Linux x64 report](https://github.com/svarness/svarness/releases/download/svarness%400.25.0/svarness-0.25.0-linux-x64.cdx.json).
The
[verification record](https://github.com/svarness/svarness/issues/875#issuecomment-8131726991)
covers npm signatures, provenance and dependency resolution. The CLI
has the same five licence and notice flags as [0.24.0](#release-0240).

## Release 0.24.0

The
[staging run](https://github.com/svarness/svarness/actions/runs/52109553044)
at
[9b8cc20e](https://github.com/svarness/svarness/commit/9b8cc20e45f071f051ebcf18c3f71fe13acd3df4)
produced the Linux x64 reports for
[CLI 0.24.0](https://github.com/svarness/svarness/releases/download/svarness%400.24.0/svarness-0.24.0-linux-x64.cdx.json),
[Agents 0.3.5](https://github.com/svarness/svarness/releases/download/svarness%400.24.0/%40svarness-agents-0.3.5-linux-x64.cdx.json),
[MCP 0.3.0](https://github.com/svarness/svarness/releases/download/svarness%400.24.0/%40svarness-mcp-0.3.0-linux-x64.cdx.json)
and
[Sandbox 0.4.0](https://github.com/svarness/svarness/releases/download/svarness%400.24.0/%40svarness-sandbox-0.4.0-linux-x64.cdx.json).
The
[verification record](https://github.com/svarness/svarness/issues/875#issuecomment-8120661388)
covers npm signatures, provenance and dependency resolution.

The CLI report flags missing top-level licence or notice files for
`@resvg/resvg-js-linux-x64-gnu`, `is-reference`, `locate-character`
and `opentui-svelte`. The licence for `svelte-toolbelt` needs review.
The three extension reports have no review flags.

## CLI 0.23.0 and standalone Code Mode

The
[CLI staging run](https://github.com/svarness/svarness/actions/runs/51784018909)
at
[bc1674ce](https://github.com/svarness/svarness/commit/bc1674cefd2c73fc8acceda81215e4bc106d4afe)
produced the CLI report and eight extension reports: Agents 0.3.4,
Collaboration 0.4.5, Git 0.1.1, LSP 0.2.0, MCP 0.2.0, SQLite Explorer
0.1.1, Talk 0.2.4 and Workflows 0.3.3. The CLI report flags 12 missing
top-level licence or notice files and one licence for review. The MCP
report flags a missing top-level notice or licence for
`@earendil-works/pi-mcp`.

The standalone library ships compiled JavaScript and a worker. The
[0.1.0 report](https://github.com/svarness/svarness/releases/download/%40svarness/codemode%400.1.0/%40svarness-codemode-0.1.0-linux-x64.cdx.json)
and
[0.1.1 report](https://github.com/svarness/svarness/releases/download/%40svarness/codemode%400.1.1/%40svarness-codemode-0.1.1-linux-x64.cdx.json)
list `quickjs-wasi@3.6.2` as the only installed dependency. See the
[verification results](README.md#what-has-been-verified) for the
provenance of each release.

## Release 0.22.0

The
[release commit](https://github.com/svarness/svarness/commit/f2e58fdba10004a4f18e13e49f9eaa9edb0986b0)
produced four reports on Linux x64 with Node 26.15.1 and npm 11.21.3.
The CLI and Collaboration reports came from the
[staging run](https://github.com/svarness/svarness/actions/runs/51177627409).
For Git and SQLite Explorer we used the
[rehearsal reports](https://github.com/svarness/svarness/actions/runs/51176215110)
only after matching the locally staged and published archives byte for
byte. Registry signatures verified for all four packages. Only the CLI
and Collaboration had npm provenance attestations.

On Linux x64 with Node 26.15.0 and npm 11.21.3, the recorded lockfiles
reproduced the installed package URLs. A cache-preferred CLI install
resolved a nested `@aws-sdk/token-providers` to 3.1195.0 instead of
3.1196.0. A fresh registry check matched the recorded versions and
integrities. The CLI report flags 12 packages without a top-level
notice or licence file and one bundled package,
`svelte-toolbelt@0.10.7`, for licence review.

## Historical reports

The first nine reports cover the CLI and extension releases tagged at
[6c945480](https://github.com/svarness/svarness/tree/6c945480654b091938c7a39873dde673f2d17c47).
The tags predate the
[inventory tooling](https://github.com/svarness/svarness/commit/b007e0218b9dfc4be9ec78b5b033ba7b14997308).
We added the input collector to a disposable checkout, hence
`svarness:modified=true`. We left the shipped dashboard builder intact
and collected its inputs in a separate build that produced identical
JavaScript. The CLI build used `NODE_ENV=production` and the original
checkout location because generated Svelte identifiers varied by path.

On 2026-12-22, all nine rebuilt archives matched the npm downloads
byte for byte. Each report was checked against a clean Linux x64
install using Node 26.15.0 and npm 11.21.3 with cached packages and
install scripts disabled. This is a snapshot of the dependency
resolution at inspection, not a reconstruction of every original
install.

## Generate the reports

Use a clean checkout of the candidate containing the
[inventory script](../scripts/release-inventory.ts) and all
`extensions/`. The older runtime baseline in the [index](README.md)
does not contain the inventory tool. Use the Node and pnpm versions in
the [root manifest](../package.json) and npm with `npm sbom` support.
Run from the repository root on Linux:

```sh
pnpm install --frozen-lockfile
out=$(mktemp -d)
node scripts/release-inventory.ts "$out/inventory"
ls "$out/inventory"
```

The equivalent
[Release inventory workflow](../.github/workflows/inventory.yml) is
manually dispatched. It uploads the archives, install lockfiles and
reports as a GitHub Actions artefact identified by commit. It has
read-only repository access and no npm publishing step. For a release
review, retain the matching reports with the release evidence before
the run expires. A locally modified checkout is marked
`svarness:modified=true`; it is not evidence of a clean release build.

## Record a report after publication

Keep each report beside its original archive. After verifying npm
publication and pushing the annotated tags, pass only the published
packages to the
[preparation script](../apps/site/prepare-inventory.ts). For a CLI
release with no extensions:

```sh
assets=$(mktemp -d)
node apps/site/prepare-inventory.ts "$assets" "$out/inventory/svarness-$version.cdx.json"
gh release create "svarness@$version" --verify-tag --title "svarness $version" --notes-file "$notes" "$assets"/*.cdx.json
```

The script checks the archive against the report, the package tag
against the recorded revision and the integrity against npm. It copies
the original JSON to the output directory with the platform in its
filename. It does not publish packages or certify the dependency list.

Include reports for extensions shipped with the CLI in the same
release. For a standalone package, use its own tag and
`--latest=false`. For an existing release, use `gh release upload`
with just the missing files. Download the public assets and compare
them byte for byte with the prepared files. The
[inventory page](https://svarness.com/security/inventory) links to the
assets after the next successful refresh.

## Replay the dependency resolution

Keep the archive beside its matching `.install` directory. In a
disposable copy on the recorded platform, run the following from that
directory. Compare the package URLs in the npm report with the packed
component and the `installed` entries in the corresponding inventory.

```sh
npm ci --ignore-scripts --omit=dev --no-fund --no-audit
npm sbom --omit=dev --sbom-format=cyclonedx
```

The lockfile describes this inspection, not a new dependency policy
for users. Review registry URLs in privately generated lockfiles
before sharing them.

## What the report covers

- `metadata.component` identifies the packed package. Metadata
  includes its SHA-512 integrity, source commit, working tree status,
  platform, Node and npm versions. First-party workspace code is
  covered by the source revision, not listed as separately installed
  dependencies.
- `svarness:origin=installed`: each tarball gets a fresh npm install
  omitting development dependencies and disabling install scripts. The
  script compares `npm ls` package URLs with `npm sbom` and checks the
  installed tarball hash. npm resolves ranges at install time;
  registry state, cache, optional dependencies, OS and architecture
  can change that set. The pnpm lockfile controls the source build,
  not a customer's npm install.
- `svarness:origin=bundled`: the
  [CLI build](../apps/terminal/build.ts) records module inputs for the
  terminal, resize worker and dashboard. For extensions, a second
  in-memory build must match every installed JavaScript chunk byte for
  byte. Packages can be both installed and bundled. Build tools are
  excluded unless their code enters a bundle. The versioned Oxc
  runtime helper is included. Other virtual helpers without a package
  identity appear as `svarness:generated`.
- `licenses` reflects package declarations. `svarness:notice` lists
  top-level licence, copying or notice files in the inspected package
  directory. For bundled inputs these are source files, _not proof of
  redistribution_. Review `svarness:review` entries, licence terms and
  the actual distributed notices before relying on them.
- `svarness:binary` identifies common native and WebAssembly file
  extensions in installed packages. It does not analyse binary
  contents, find all vendored code, run postinstall downloads or
  include external executables, provider services or packages
  installed later.

List items for manual review across all recorded packages:

```sh
jq -r '(.metadata.component, .components[]) as $c | $c.properties[] |
  select(.name=="svarness:review") | [$c.purl, .value] | @tsv' *.cdx.json | sort -u
```
