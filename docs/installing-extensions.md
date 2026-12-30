---
title: Install and manage extensions
description:
  Install npm packages or local files for one project or every
  project. Update, disable or remove extensions and fix load errors.
---

# Install and manage extensions

Choose an [official extension](official-extensions.md), a
[community package](#community-extensions) or a
[local file](#load-an-extension-automatically). Extensions run with
your user account’s access. Review the code before loading it.

## Install an npm extension

For every project, run the install command in a shell without a scope
flag. For example, to add [voice input](talk.md):

```sh
svarness install npm:@svarness/talk
svarness list
```

For one project, run the command from that folder with `--project`.
For example, to add [shared rooms](agents.md#rooms):

```sh
svarness install npm:@svarness/agents --project
svarness install npm:@svarness/collaboration --project
svarness list --project
```

Use `--workspace DIR` to choose a different workspace. If you use npx,
replace `svarness` with `npx svarness@latest`. In an open session, run
`/reload`, then `/extensions` to see what loaded. Project packages
load only in a [trusted workspace](trust.md).

- [Install and update](../packages/app/src/extensions/npm.ts) need
  `npm` on your path. npm applies your configured release-age policy.
  svarness skips lifecycle scripts and adds no waiting period.
- Each package gets an isolated npm directory under
  `extension-packages/` in the
  [personal config folder](#load-an-extension-automatically) or
  `.svarness/`. The
  [installer](../packages/app/src/extensions/packages.ts) doesn't edit
  your project's dependencies. Keep `.svarness/extension-packages/`
  out of version control.
- Packages can declare companion extensions. The installer reuses
  existing installations. Updating retries missing companions.
  Removing the last package that needs a companion removes it too,
  unless you installed it directly. Use F2 to keep a companion off.
- F2 → Extensions lists the package version and scope. Each entry
  keeps its switch, settings and secrets across updates as long as its
  package name, scope and relative path stay the same.

## Community extensions

Other developers can publish extensions on npm using the same
[package format](extension-api.md#publish-an-npm-extension). Check the
publisher and review the source before installing. Use the
[same install command](#install-an-npm-extension) with the full npm
package name.

## Update or remove an extension

Use the same scope as the original installation. For example, to
update Collaboration in one project:

```sh
svarness update npm:@svarness/collaboration --project
```

To uninstall it instead, run
`svarness remove npm:@svarness/collaboration --project`. Apply either
change with `/reload`.

### Pin an exact version

`svarness install npm:@svarness/agents@0.2.0` pins an exact version.
`svarness update` updates all unpinned personal packages. Add
`--project` to update project packages instead. Reinstall without a
version to unpin. No downloads happen at startup.

## Upgrade or roll back

The CLI and extensions ship separately. Upgrading the CLI keeps your
installed packages. If you're coming from a CLI with bundled
extensions, [install the ones you use](official-extensions.md).

1. Record `svarness --version`, `svarness list` and
   `svarness list --project`. Check the
   [CLI release notes](https://github.com/svarness/svarness/blob/main/apps/terminal/CHANGELOG.md)
   for API changes. The
   [installer](../packages/app/src/extensions/package/store.ts) checks
   package names, versions and entry files, not API compatibility.
2. Back up [room history](agents.md#return-to-a-room). Update the CLI
   and the extensions you use together. Restart and check
   `/extensions`. For your own code, see
   [Migrate an extension](extension-api.md#migrate-an-extension).
3. To roll back, reinstall the recorded versions in their original
   scopes and run the matching CLI, for example `npx svarness@0.16.0`.
   Reinstalling code does not reverse a data migration.

## Load an extension automatically

- _Every project:_ put the file in `~/.config/svarness/extensions/`,
  or `$XDG_CONFIG_HOME/svarness/extensions/` if set.
- _One project:_ use `.svarness/extensions/` in the workspace. These
  files load only with [project trust](trust.md). An explicit `-e`
  loads the named file independently of that decision.

The [loader](../packages/app/src/extensions/files.ts) looks for `.ts`,
`.mts`, `.js` or `.mjs` files. For a folder, it uses
[`svarness.extensions` in `package.json`](extension-api.md#publish-an-npm-extension),
`index.ts` or `index.js`. Each entry must default-export a setup
function. [Try a file for one run](custom-extensions.md#add-a-command)
before moving it into either folder.

## Turn extensions on or off

Run `/extensions` to see current and pending switches, loaded files
and errors. In [F2 → Extensions](settings.md#extensions), choose a
package or a file. Files, including package folder entries and files
named with `-e`, use their absolute path. Switching a file on does not
grant trust to its project.

Run `/reload` to apply pending changes in the same session. Disabled
files are not imported. A renamed file gets its own switch.

## Change or troubleshoot an extension

Run `/extensions` first. Look for the file or package, its switch and
any load error.

- _Missing project extension:_ check `/trust` and the project folder.
  For an npm package, compare `svarness list` with
  `svarness list --project` to check where you installed it.
- _Changes aren't showing:_ edit the file or ask the model to amend
  it. After a file-tool edit, svarness tries loading the enabled
  extension to report errors. The running version stays active until
  `/reload`. If the extension needs a newer CLI, restart with that
  version. [Reload](../apps/terminal/src/main.ts) reopens the session
  in the same process.
- _Setup failed:_ tool, command and theme names must each be unique,
  including built-ins. A failed file registers nothing. Other files
  still load. See
  [setup and cleanup](extension-api.md#set-up-and-unload-an-extension).
- _Blocked tool call:_ the model receives the extension's file name.
  The [prompt](../packages/model/src/prompt/extensions.ts) tells it to
  ask rather than edit the rule to get around it. This is an
  instruction, not a security boundary.
