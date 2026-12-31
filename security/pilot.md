# Managed workstation pilot

Start with one approved chat provider and no extensions. Rehearse with
the [offline model](examples/offline-model.ts) first. It intercepts
requests, asks for `printf FILE_645` and returns `OK`. No account,
sign-in or live provider is involved. The
[decision example](examples/tool-decision.ts) is a separate opt-in
trial.

## Prepare and pin the CLI

Use Linux, Bash, Node ≥26.4, npm and Bubblewrap with network
namespaces. Start in a disposable shell at the repository root with
both commits available and the workspace dependencies already
installed by pnpm. The rehearsal copies those dependencies after
comparing lockfiles; it does not download anything. Allow space for
two builds.

For a managed npm deployment, stage
`npm install --prefix "$prefix" --save-exact svarness@0.21.0` in a
separate empty prefix using the approved registry. Verify the artifact
and dependency lock before distributing the installation. Invoke
`"$prefix/node_modules/.bin/svarness" --version` by absolute path.
Keep the previous installation and lock for rollback. An exact
top-level version alone does not pin transitive dependencies.
`svarness update` updates extension packages, not this CLI
([arguments](../packages/app/src/args.ts)).

```bash
set -euo pipefail
umask 077
d=$(mktemp -d /var/tmp/svarness-pilot.XXXXXXXX)
builds="$d/builds"
mkdir "$d/home" "$d/work" "$d/build-home"
build_cli() {
  local src="$builds/$1" dep
  mkdir -p "$src"
  git archive "$2" | tar -x -C "$src"
  cmp pnpm-lock.yaml "$src/pnpm-lock.yaml"
  for dep in node_modules apps/{terminal,web}/node_modules packages/*/node_modules; do
    cp -a "$dep" "$src/$dep"
  done
  (cd "$src/apps/terminal" && env -i HOME="$d/build-home" PATH="$PATH" node build.ts)
}
build_cli 0.20.0 20f2d4d8a1c336fc867de8892c0cb95b4f7432be
build_cli 0.21.0 6c945480654b091938c7a39873dde673f2d17c47
```

Keep both trees in place: the offline npm install links the local
folder into an isolated prefix. Continue in the same shell.

```bash
cp security/examples/{offline-model,tool-decision}.ts "$d/"
cd "$d/work"
printf '%s\n' 'REPO_731: synthetic project' > AGENTS.md
cli="$d/tools/node_modules/.bin/svarness"
config="$d/home/config/svarness"
receipt="$config/pilot-decision.txt"
clean() {
  env -i HOME="$d/home" PATH="$PATH" SHELL=/bin/sh TERM="${TERM:-xterm}" \
    XDG_CONFIG_HOME="$d/home/config" XDG_STATE_HOME="$d/home/state" "$@"
}
pin() {
  clean npm install --offline --ignore-scripts --no-audit --no-fund \
    --prefix "$d/tools" "$builds/$1/apps/terminal"
  test "$(clean "$cli" --version)" = "$1"
}
model=anthropic/claude-haiku-4-5
pilot() {
  clean SVARNESS_MODEL="$model" ANTHROPIC_API_KEY=offline-test \
    SVARNESS_FIXTURE_COMMAND=1 NODE_OPTIONS="--import=$d/offline-model.ts" \
    bwrap --unshare-net --ro-bind / / --dev /dev --proc /proc --bind "$d" "$d" \
    -- "$cli" --no-approve "$@"
}
pin 0.20.0
clean "$cli" --list-models | grep -Fx "$model"
pilot -p USER_239
```

Expect two intercepted POSTs to
`https://api.anthropic.com/v1/messages` with `beta: true` and model
`claude-haiku-4-5`, with `apiKey: true` (presence only). Check `repo`
and `user` on the first, `result` and `file` on the second, then `OK`.
The second marker comes from the shell result, not a file read. `OK`
alone is scripted, not proof. Compare [data flows](data-flows.md):
denying project trust did not exclude the project instructions. The
preload is test code, not a network control.

Run `pilot` from a terminal. Check `/extensions` for zero loaded and
zero failed, `/storage` for the database under `home/state/svarness`,
and F2 for Model, Project trust, Project context, Classifier and
request settings. Check the header against the request model: F2 can
show an unset session choice under an environment override. Quit with
Ctrl+C twice before changing versions.

## Update and verify selection

```bash
cp -a "$d/home" "$d/before-update"
pin 0.21.0
pilot -p USER_239
test ! -e "$receipt"
if pilot --model openai/gpt-4.1-mini -p USER_239 > "$d/override" 2>&1; then
  echo 'Unexpected success with an unconfigured provider' >&2
  exit 1
fi
grep -F 'No credentials for OpenAI' "$d/override"
```

The last invocation should report `No credentials for OpenAI`, not use
the configured Anthropic key or send a request. This checks an
override, not a provider allowlist. Repeat the interactive checks
before adding anything.

- `--model provider/model` sets the session choice and suppresses
  `SVARNESS_MODEL` for this launch. Otherwise a valid `SVARNESS_MODEL`
  overlays the resumed selection or new-session defaults. `/model`
  changes the session; `/model default` saves its choice for new
  sessions, not the environment override. See
  [startup](../apps/terminal/src/open-app.ts),
  [session selection](../packages/app/src/settings/session-model.svelte.ts)
  and [settings storage](../packages/store/src/settings.ts).
- `--approve` or `--no-approve` wins over the nearest saved folder or
  ancestor decision, then F2 Project trust. Only project extensions
  depend on that trust. Personal extensions and explicit `-e` files
  can load without it. Check `/extensions`, not just installed
  packages. See [trust](../packages/model/src/trust.ts),
  [discovery](../packages/app/src/extensions/files.ts) and
  [loading](../packages/app/src/extensions/load.ts).

## Optional decision record

Policy for this trial: allow model `run_command` calls and keep only
the last pre-execution decision. The receipt contains neither
arguments nor output. The [example](examples/tool-decision.ts) uses
the public
[`tool_call` and `private_file` APIs](../packages/domain/src/harness-api/index.ts).
It returns no block, including on write failure. The record is
replaceable, not proof of success or a tamper-resistant log. The CLI's
own activity records are separate.

```bash
mkdir -p "$config/extensions"
cp "$d/tool-decision.ts" "$config/extensions/"
pilot -p USER_239
test "$(cat "$receipt")" = 'run_command: allow'
rm "$receipt"
pilot
```

1. `/extensions` should show one loaded, `tool-decision.ts (user)` On.
   Enter `!printf direct-one > one` and `!!printf direct-two > two`
   separately. Both run directly; only `!` shares output on a
   subsequent turn. Neither goes through `tool_call`
   ([shell tests](../apps/terminal/src/bang.test.ts)).
2. In F2 filter for `tool-decision`, press Enter to switch Off, then
   Esc twice. Check `/extensions` for the pending change, `/reload`,
   then `/extensions` for Off and zero loaded. Quit. Use the same
   profile: the
   [switch](../packages/app/src/settings/extension/settings.svelte.ts)
   persists in `settings.json`.

```bash
test "$(cat one)" = direct-one
test "$(cat two)" = direct-two
test ! -e "$receipt"
pilot -p USER_239                 # disabled
test ! -e "$receipt"
rm "$config/extensions/tool-decision.ts"
pilot -p USER_239                 # removed
test ! -e "$receipt"
```

Check the same result marker on each run and `/extensions` for no
entry after removal. Removing the file does not delete a previous
receipt or the saved Off switch. If reinstalling at the same path,
check F2 and reload.

[Dispatch](../packages/model/src/tools/dispatch.ts) runs
[before hooks](../packages/app/src/extensions/tool-hooks.ts) on parsed
model calls, including tools dispatched from codemode. A hook can
block before execution; `tool_result` can replace returned text after
execution. This example ignores other tools. Neither hook mediates
arbitrary extension code, provider connections or direct shell input.
It is not a sandbox.

## Roll back and remove

With the CLI stopped, restore the matching profile rather than
assuming an older CLI can read a newer database. This discards later
profile changes from the active copy, not workspace edits.

```bash
mv "$d/home" "$d/after-update"
cp -a "$d/before-update" "$d/home"
pin 0.20.0
pilot -p USER_239
clean npm uninstall --offline --ignore-scripts --no-audit --no-fund \
  --prefix "$d/tools" svarness
test ! -e "$cli"
test -f "$d/home/state/svarness/history.db"
test -f "$d/home/state/svarness/observability.db"
cd /
rm -r -- "$d"
test ! -e "$d"
```

Uninstall left the database. The last removal covers only this
disposable tree, including the profiles, workspace, npm prefix and
both builds. For a deployed workstation follow
[local data and cleanup](local-data.md), including relocated
databases, copies and credential removal.

## Customer account check — not exercised here

In a separate clean OS profile without the preload, use the verified
CLI and an empty synthetic workspace. Check `--list-models` for the
approved ID. Start with `--no-approve`, inspect `/extensions`, then
use `/login` with the organisation's test account and `/model` to
select the approved pair. Use `/model default` and reopen to check
persistence without environment overrides. Keep secrets out of launch
arguments, shared profiles, repositories and evidence.
[Provider access](../packages/model/src/access/index.ts) also
recognises environment credentials. Check for inherited credentials
and note that local commands can inherit the environment.

Compare the actual account, destination and requests with the
[inventory](data-flows.md) using approved provider and network
records. Review secondary requests and extensions separately. Device
management must protect the installation, profile, extension sources
and logs; identity controls must restrict accounts and revoke access;
network controls must enforce permitted destinations. Users can change
settings, supply flags, disable extensions or run another binary. None
of these defaults provides central enforcement.

## Evidence and limits

Linux, Node 26.15.0, npm 11.21.3. Local builds from
[0.20.0](https://github.com/svarness/svarness/tree/20f2d4d8a1c336fc867de8892c0cb95b4f7432be)
and
[0.21.0](https://github.com/svarness/svarness/tree/6c945480654b091938c7a39873dde673f2d17c47),
using installed dependencies with identical `pnpm-lock.yaml`.

| Offline check                       | Observed                                                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Install → update → restore          | 0.20.0 → 0.21.0 → 0.20.0; both POST markers and `OK` each time                                                               |
| Model override without a second key | OpenAI credential error, no intercepted request                                                                              |
| Decision example                    | `run_command: allow` only when On. No receipt for direct shell. The command still ran without a receipt when Off or removed. |
| Uninstall                           | CLI absent, database present until profile cleanup                                                                           |

The [launch](../apps/terminal/src/launch.test.ts),
[selection](../packages/app/src/settings/launch-model.test.ts),
[access](../packages/model/src/access/access.test.ts),
[trust](../packages/model/src/trust.test.ts),
[extension](../apps/terminal/src/extensions/user/user.test.ts) and
[hook](../packages/model/src/tools/hooks.test.ts) suites passed on
0.21.0. This is not a test of a published npm tarball, customer device
policy, provider authentication or external pilot.
