# Local data and removal

Scope: [#873](https://github.com/svarness/svarness/issues/873), local
CLI without extensions. Tested Linux, Node 26.15.0,
[405f0c9](https://github.com/svarness/svarness/tree/405f0c92e0d930d4b49d3cf27bd69c45b6599964)
([CLI manifest](../apps/terminal/package.json): `0.21.0`). This checks
source, not the published tarball, a live account or a backup system.

## Inspect before removing anything

- In the pilot environment, run
  [/storage](../packages/app/src/commands/storage-command.ts) for the
  active database, path source, size and row counts. Check
  [F2 → Data and retention](../packages/app/src/settings/sections.ts)
  for the saved path and limits. A changed path takes effect on reload
  or restart; it does not move or delete the previous database.
- [/session and /history](../packages/app/src/commands/session-commands.ts)
  identify the current session and show workspace history. `/trust`
  shows the [decision and its source](../packages/app/src/trust.ts).
  `/logout` without an ID lists stored providers before selection.
  Inspect file owners and modes with `stat`, not by printing secrets.
- [Startup](../apps/terminal/src/open-app.ts) can create files and
  prune data. Inspect paths offline first if preserving evidence.
  [--no-session](../apps/terminal/src/main.ts) puts `history.db` and
  `observability.db` in memory, though startup still reads
  `settings.json` and opens model access. It does not prevent
  workspace edits, logs or independent copies.

## What is stored

[Configuration](../packages/domain/src/rules/paths.ts#L30) is under
`${XDG_CONFIG_HOME:-$HOME/.config}/svarness`.
[State](../packages/store/src/location.ts) is under
`${XDG_STATE_HOME:-$HOME/.local/state}/svarness`. The SQLite storage
folder is `SVARNESS_DB_PATH`, then `database_path` in configuration
`config.json`, then the state folder. Inside that folder svarness
stores `history.db` and `observability.db`. The overrides do not
relocate `settings.json` or other configuration files.

File permissions are not encryption. The CLI writes readable JSON,
text and ordinary SQLite. A process with the same user's access can
read them. Modes below are POSIX; verify actual directories, ACLs,
shared volumes and disk encryption separately. Creation modes alone do
not tighten existing files or directories.

- [Model credentials](../packages/model/src/access/credentials.ts):
  configuration `auth.json`, keyed by provider. API key entries can
  contain a literal, environment references, stored environment values
  or a `!` helper command. OAuth entries include access and refresh
  tokens and expiry.
  [Private file handling](../packages/model/src/access/auth-file.ts)
  checks the file and immediate directory for symlinks and, where
  available, owner; it sets `0600` and `0700` respectively on POSIX.
  Expiry is not file deletion. Stored entries remain until changed or
  removed.
- [Trust](../packages/model/src/trust.ts): `trust.json` beside auth,
  created `0600`; saved folder decisions persist until changed or
  removed. The nearest matching ancestor can apply after a child entry
  is removed. Session-only trust and `--approve` / `--no-approve` do
  not themselves write decisions. The database path writer sets
  `config.json` to `0600`.
- [Settings](../packages/store/src/settings.ts): configuration
  `settings.json`, written atomically via temp file + rename at `0600`
  (new parent directories `0700`). Persists independently of SQLite
  databases and session expiry until changed or removed.
- [SQLite](../packages/store/src/db.ts): each database file is `0600`,
  new parent directories `0700`. Include SQLite's adjacent `-wal` and
  `-shm` files when present. Storage is split into two v1 databases by
  lifecycle:
  - `history.db`
    ([`history/schema.sql`](../packages/store/src/history/schema.sql)):
    durable user data — `sessions`, `turns`, `messages`,
    `message_fts`, `team_mail` and
    [saved drafts and snippets](../packages/store/src/history/draft-library.ts)
    (`composer_library`).
    [Message parts](../packages/store/src/history/transcript.ts#L119)
    can include images, thinking, tool context, commands, output,
    views and before/after file contents for undo. Drafts and snippets
    persist independently of session expiry until removed or
    overwritten.
  - `observability.db`
    ([`observability/schema.sql`](../packages/store/src/observability/schema.sql)):
    disposable, retention-pruned data —
    [activity and usage](../packages/store/src/observability/columns.ts)
    in the unified `events` table (`tool_spans`, `turn_spans`),
    `eval_runs`, `message_deliveries` and indexed tool context
    (`context_sources`, `context_chunks`, `context_fts`). Events
    include timestamps, workspace/session references, model and
    side-request usage, costs, errors and event payloads that can
    contain tool arguments, output or errors. Treat it as sensitive
    even where masking and truncation apply. Deleting
    `observability.db` loses no settings and no chat history.
- Optional extensions:
  [settings and JSON values](../packages/app/src/extensions/storage.ts)
  use `settings.json`.
  [Secrets](../packages/app/src/extensions/credentials.ts) use
  `extension-secrets.json` beside auth, keyed by extension identity
  and name, with the same private file handling. Both stores support
  explicit deletion, not session expiry. Extensions can choose other
  [private files](../packages/app/src/extensions/helpers.ts) and
  register field paths in
  [`.extension-redactions.json`](../packages/app/src/extensions/private/redactions.ts)
  in configuration. Other extension writes have their own permissions
  and lifecycle.

### Copies outside the database

Session expiry does not remove these. Unless noted, they remain until
removed by the owner or the surrounding system.

- Under state, [warnings.log](../packages/app/src/warnings.ts) appends
  warning names and messages (`0600` on creation);
  [views/](../apps/terminal/src/views.ts) caches compiled templates
  (`0700` new directory, file mode subject to umask).
- In the OS temporary directory,
  [shell overflow](../packages/local/src/shell.ts) can leave full
  output in `svarness-shell-*.log` (`0600`). The
  [external editor](../packages/app/src/composer/external-editor.ts)
  uses `svarness-*/prompt.md` (`0600`) and removes the directory in
  `finally`; check for interrupted runs and editor backups.
- [Print mode](../apps/terminal/src/print.ts) returns the reply; JSON
  also includes a session ID unless `--no-session`. Redirections, CI
  logs, clipboard copies, browser captures and workspace edits are
  controlled by their destinations, not the database.
- Optional [eval results](../packages/eval/src/eval/command.ts) go to
  [`.svarness/eval-results/`](../packages/eval/src/replay/advice.ts)
  in the workspace or `--out`; `--db` can select a separate event
  database. [JSON results](../packages/eval/src/results.ts) include
  run metrics, checks and possible session IDs and errors. An
  extension [saving a turn](../packages/eval/src/library/index.ts) can
  write the prompt, checks, base commit and optional `start.patch`
  under [`.svarness/evals/`](../packages/eval/src/case/paths.ts). New
  result and [case files](../packages/eval/src/case/write-case.ts) use
  normal filesystem defaults and umask, not the auth file mode.

## Logout

Use
[/logout provider-id](../packages/app/src/commands/provider-commands.ts#L71)
for each pilot account. Recheck `/logout` after restart. This removes
that local entry, not the file, other accounts, extension secrets,
trust or history.
[Environment credentials](../packages/model/src/access/index.ts#L174)
can still work. Remove injected keys at their source and clear helper
or secret-manager entries separately. Ask the provider administrator
about revocation and deletion of hosted records; local logout is not
proof of either.

## Expiry

[Startup pruning](../packages/app/src/storage.ts#L72) is best effort,
not a background timer. Errors can be swallowed; verify after restart.

- [Session and undo defaults](../packages/app/src/settings/settings.svelte.ts#L192)
  are both [Forever](../packages/app/src/settings/storage-fields.ts).
  [Positive limits](../packages/store/src/history/retention.ts) use
  session last-update time across the database, not the age of
  individual turns. A pinned widget or explicitly preserved resume ID
  protects that session and its agent ancestors. A recent agent also
  keeps the session tree from expiring. Undo ages separately: trimming
  removes stored before/after text but keeps messages and change
  metadata.
- Expiring a session tree removes history, associated indexed context
  and
  [session events](../packages/store/src/observability/usage.ts#L211),
  not independent forks. Startup also purges indexed context older
  than seven days in the current workspace.
- [Activity defaults](../packages/store/src/observability/index.ts#L55)
  are 14 days and 100,000 events.
  [F2](../packages/app/src/settings/observability-fields.ts) adjusts
  these independently.
  [Pruning](../packages/store/src/observability/retention.ts) applies
  age then count to events and delivery records separately; disabling
  the age limit leaves the count limit. Old eval labels are age-pruned
  only when no events remain for their session at that step.

## Deletion

There is no built-in
[delete-by-ID command](../packages/app/src/commands/commands.ts).
Changing retention can remove _all_ eligible sessions, not just the
pilot. `/new` starts another session.
[/storage compact](../packages/store/src/db.ts#L315) checkpoints and
vacuums the database to reclaim space; it is not secure erasure.

For a dedicated pilot, stop every process using the profile. Remove
only the verified pilot configuration and state directories, any
separately located databases and their sidecars, and pilot-owned
copies listed above. Include interrupted credential writes (`*.tmp`).
Check that those paths are absent before relaunch. Do not remove a
shared profile or an entire project's `.svarness` directory to clear
one session. Have the backup or sync owner handle replicas, snapshots
and restore policies separately.

## Uninstall

For a global npm installation, `npm uninstall -g svarness` removes the
[package](../apps/terminal/package.json), not the profile. If
applicable,
[`svarness remove npm:name`](../packages/app/src/extensions/packages.ts)
with `--project` for project installs removes the installation record
and tree, not saved values or secrets. Check
[loose extensions and package locations](../packages/app/src/extensions/files.ts)
under configuration and the project's `.svarness` separately.

## Reproduce the evidence

From the tested revision with workspace dependencies installed, use a
clean checkout without environment files. The following Bash probe
uses a new home, no inherited provider or database settings, and four
separate Node processes. It calls the local account and startup
storage code, not the terminal UI. Only the synthetic database is
backdated.

```bash
(
set -eu
p=$(mktemp -d)
trap 'rm -rf -- "$p"' EXIT
for step in seed trim expire verify; do
  env -i PATH="$PATH" HOME="$p" TMPDIR="$p" STEP="$step" node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { open_model_access } from './packages/model/src/access/index.ts';
import { open_databases } from './packages/store/src/index.ts';
import { open_session_stores } from './packages/app/src/open-stores.ts';
import { prune_at_startup } from './packages/app/src/storage.ts';
const a = await open_model_access();
assert.equal(a.auth_error, undefined);
const dbs = open_databases();
const s = open_session_stores(dbs, () => false, x => x);
const load = id => s.history.load('pilot', id);
const prune = (session_days, undo_days) => prune_at_startup(
  dbs, 'pilot', s, { session_days, undo_days }, []);
const change = { path: 'x', status: 'applied', before: 'a', after: 'b' };
const step = process.env.STEP;
if (step === 'seed') {
  await a.login('openai', 'api_key', {
    prompt: async () => 'synthetic-not-a-key', notify() {} });
  for (const path of [a.auth_path, dbs.history.filename, dbs.observability.filename])
    assert.equal(statSync(path).mode & 0o777, 0o600);
  for (const id of ['old', 'keep']) s.history.save('pilot', id, [
    { role: 'user', text: id },
    { role: 'assistant', text: 'done', changes: [change] }]);
  dbs.history.exec("UPDATE sessions SET updated=1 WHERE id='old'");
  s.observability.record({ workspace: 'pilot', session_id: 'old' },
    0, { type: 'tool_start', name: 'read', call_id: 'test' });
  s.observability.flush();
} else if (step === 'trim') {
  prune(0, 0);
  assert.deepEqual(await a.stored(), ['openai']);
  assert.equal(load('old')[1].changes[0].before, 'a');
  await a.logout('openai');
  prune(0, 7);
  assert.equal(load('old')[1].changes[0].omitted, true);
} else if (step === 'expire') {
  assert.deepEqual(await a.stored(), []);
  assert.equal(load('old')[0].text, 'old');
  prune(30, 7);
  assert.equal(load('old'), undefined);
  assert.equal(s.observability.event_total(), 0);
} else {
  prune(30, 7);
  assert.equal(load('old'), undefined);
  assert.equal(s.observability.event_total(), 0);
}
assert.equal(load('keep')[0].text, 'keep');
assert.equal(load('keep')[1].changes[0].before, 'a');
await a.close();
dbs.close();
console.log(step, 'passed');
JS
done
rm -rf -- "$p"
test ! -e "$p" && echo 'profile removed'
)
```

Observed: all four steps passed and the profile was absent. Only the
aged conversation expired. Its recent event survived until separately
aged. This demonstrates selective expiry, not an interactive request
to erase one session or byte-level destruction.

Existing checks: 139 tests passed in the following 12 files, including
[logout](../packages/model/src/access/access.test.ts#L152),
[deletion by workspace and ID](../packages/store/src/history/store.test.ts#L795),
[retention and rollback](../packages/app/src/storage.test.ts), and
[activity limits](../packages/store/src/observability/index.test.ts#L393).

```bash
(
set -eu
p=$(mktemp -d)
trap 'rm -rf -- "$p"' EXIT
env -i PATH="$PATH" HOME="$p" TMPDIR="$p" \
  ./node_modules/.bin/vp test run --no-cache \
  packages/model/src/access/{auth-file,access,credentials}.test.ts \
  packages/model/src/trust.test.ts packages/store/src/{db,location,context}.test.ts \
  packages/app/src/{storage,extensions/credentials}.test.ts \
  packages/store/src/history/store.test.ts \
  packages/store/src/observability/{index,eval-runs,usage}.test.ts
)
```
