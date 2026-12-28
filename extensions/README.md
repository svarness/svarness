# Independent extensions

Each folder is an independent `@svarness` package. Its `package.json`
lists the built entry under `svarness.extensions`. The CLI does not
install these packages by default. Use `-e` or
[load an extension automatically](../docs/installing-extensions.md#load-an-extension-automatically).

## Check types in the workspace

Root formatting and linting use the same public CLI types as the
language server and `check:api`. From the repository root, install the
packed CLI after cloning or changing the public API:

```sh
pnpm install --frozen-lockfile
packed=$(mktemp -d)
pnpm run build
(cd apps/terminal && pnpm pack --pack-destination "$packed")
npm install --prefix extensions --no-save --package-lock=false "$packed"/svarness-*.tgz
```

A package’s own `node_modules/svarness` takes precedence over
`extensions/node_modules/svarness`.

## Check all packages

```sh
pnpm run lint
pnpm run check:boundaries
pnpm --filter './extensions/*' run check:api
node tools/checks/extension/ci.ts extensions "$packed"
```

The [CI runner](../tools/checks/extension/ci.ts) installs each package
with the packed CLI in a temporary directory, then runs `check:api`,
`build` and `test`.

## Try one package

Use the CLI archive above. For example, from the repository root:

```sh
cd extensions/talk
npm install --no-save "$packed"/svarness-*.tgz
npm run check:api
npm run build
npm test
npm pack --dry-run
scratch=$(mktemp -d)
XDG_CONFIG_HOME="$scratch/config" SVARNESS_DB_PATH="$scratch/state.db" \
  ./node_modules/.bin/svarness --workspace "$scratch" -e "$PWD/dist/commands.mjs"
```

The temporary configuration keeps the test separate from installed
copies. Run `/extensions`, `/talk status`, then `/reload` and check
`/extensions` again. No recording or model request is needed.
