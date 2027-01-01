---
title: Sandboxes
description:
  Run an agent at a remote provider, limit its internet access and
  recover its changes if the session ends unexpectedly.
---

# Sandboxes

A sandbox runs an agent's commands and file tools on a copy of your
repository at a provider. The model connection and its keys stay on
your machine. The provider receives your files, including any
[secrets in the copy](#what-it-does-not-protect-against).

## Start an agent in a sandbox

1. Install the
   [Sandbox](https://github.com/svarness/svarness/tree/main/extensions/sandbox#install)
   and
   [Agents](https://github.com/svarness/svarness/tree/main/extensions/agents#install)
   extensions. Run `/reload` in an open session.
2. In a Git repository with at least one commit, run `/sandbox key`
   and choose a [provider](#providers). For Docker Cloud, also set
   [Sandbox images](#settings).
3. Run `/sandbox` to check that the provider is ready and see what
   network access the agent will have. The default is Open.
4. Ask for the provider by name, for example: “Run the tests in a
   Daytona sandbox and report any failures.” Check the `agent_spawn`
   result for `in a daytona sandbox`. The default workspace is local.

When the agent stops, its changes come back on `agents/<name>`. See
[how Agents lands the branch](agents.md#landing-a-branch).

## Detached autonomous jobs

Unlike tethered subagents (where the model connection stays on your
machine), a detached sandbox job runs `svarness` autonomously inside
the sandbox so you can keep working locally or close your terminal.

### Setup for detached jobs

Because `svarness` runs inside the remote sandbox rather than on your
host, it needs **Node ≥ 26.4** and `git` in the sandbox image, plus a
model API key (local `/login` keys stay in `auth.json` on your machine
and are not copied to detached sandboxes).

- **Daytona v2**:
  1. Create a named image in Daytona (for example `svarness-node26`)
     from a Dockerfile with Node 26+ and `svarness` preinstalled
     (Daytona's default platform image does not include Node or
     `npx`):
     ```dockerfile
     FROM node:26-bookworm
     RUN npm install -g svarness
     ```
  2. Add your model provider key in Daytona Dashboard → **Secrets**
     with `allowed_domains` set to that provider's API host (for
     example `FIREWORKS_API_KEY` → `api.fireworks.ai`). Daytona's
     outbound proxy injects the real key without exposing it inside
     the sandbox.
  3. Set `daytona=svarness-node26` in F2 → Extensions → Sandbox →
     Sandbox images, and verify with `/sandbox`.
- **Docker Cloud**:
  1. Set `docker-cloud=node:26` (or a custom `node:26-bookworm` image
     with `svarness` preinstalled) in F2 → Extensions → Sandbox →
     Sandbox images, and verify with `/sandbox`.
  2. Save a spend-capped model API key for detached jobs with
     `/sandbox secret <NAME>` (for example,
     `/sandbox secret FIREWORKS_API_KEY`) and enter it in the masked
     prompt. Pass that name in `env_keys` when launching a job;
     `env_keys` resolves from `/sandbox secret` first and falls back
     to the host environment. (Prefer a separate spend-capped key over
     your primary `/login` key, since Docker Cloud has no built-in
     secret proxy.)

### Launch a detached job with sandbox_run

`sandbox_run` takes a self-contained `prompt`, uploads the repository
snapshot and starts `svarness --approve --no-session --mode json` in
the sandbox. It returns a job ID immediately. Optional settings:

- `name`: a unique job name, also used for the `agents/<name>` branch.
- `provider`: sandbox provider ID, such as `daytona` or
  `docker-cloud`. Defaults to the first ready provider.
- `model`: a `provider/model` override for the agent. `thinking` sets
  its thinking level.
- `max_cost`:
  [session budget in USD](usage.md#set-a-session-cost-limit), passed
  as `--max-cost`.
- `secrets`: Daytona project secret names for proxy injection.
- `env_keys`: environment variable names to forward. Values come from
  `/sandbox secret <NAME>` first, then the host environment.

On Daytona v2, `process-exit-action` stops the sandbox when the job
exits.

### Check and collect sandbox jobs

- **`sandbox_status`** / **`/sandbox jobs`**: checks running jobs,
  shows status, cost, reply summary and stderr tail, and stops
  finished sandboxes so they do not sit idle.
- **`sandbox_collect`** / **`/sandbox collect <id>`**: pulls the
  finished job's reply and commits onto `agents/<name>` (excluding
  `.svarness-job` metadata) and deletes the sandbox (or stops and
  keeps it with `keep: true` / `--keep`). To stop a running job and
  collect partial work, pass `force: true` or run
  `/sandbox collect <id> --force`.

Job metadata is stored locally in `sandbox-jobs.json` in your svarness
config directory, and saved job secret names (never values) are
indexed in `sandbox-secrets.json`. Secret values live only in
`extension-secrets.json`.

## Providers

| Provider ID                                                                                                           | Key                                                      | Image          |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------- |
| [daytona](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/providers/daytona/entry.ts)           | Daytona API key                                          | Optional image |
| [docker-cloud](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/providers/docker-cloud/entry.ts) | `<Docker ID>:<access token>` with Cloud Sandboxes access | Required       |

The Docker Cloud setup prompt lists a Docker Agentic Platform
subscription as a prerequisite.

For a provider
[added by an extension](extension-sessions.md#add-a-sandbox-provider),
enter its ID in Sandbox providers to enable it for agents and
clean-up. These providers don't use `/sandbox key`. Check what
isolation the extension provides: the extension itself runs on your
machine.

## Keys and job secrets: /sandbox

Use `/sandbox key daytona` or `/sandbox key docker-cloud` to add or
replace a provider key. Enter it in the masked prompt, not in the
conversation. The host's
[extension secrets](extension-api.md#store-a-secret) store requires at
least eight characters and saves values in `extension-secrets.json`
beside `auth.json`.

To remove a saved provider key, [clean up](#clean-up) first, then run
`/sandbox forget <provider>`. Without the key, `/sandbox clean` can't
check that provider.

For detached jobs that need model API keys or other environment
variables inside the sandbox, run `/sandbox secret <NAME>` (for
example, `/sandbox secret FIREWORKS_API_KEY`) and enter the value in
the masked prompt. Run `/sandbox secret` to list saved names and
`/sandbox secret forget <NAME>` to remove one. Both `/sandbox` and F2
→ Extensions → Sandbox show which provider keys and job secret names
are saved (never values).

## Settings

Open F2 → [Extensions](settings.md#extensions) → Sandbox.

- Sandbox providers: enter comma-separated IDs to limit the choices.
  Leave blank to use built-in providers with stored keys.
- Sandbox images: enter `provider=name` pairs, for example
  `daytona=svarness-node26, docker-cloud=node:26`. Repeat an ID to
  give the [image probe](#image-probe) alternatives.
- Sandbox size: choose CPUs and memory for Docker Cloud. Daytona uses
  the image's or platform's default resources.

The same
[panel](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/setup/preferences.ts)
controls [network access](#run-a-sandbox-without-internet-access),
[user files](#what-it-does-not-protect-against),
[running limits](#cost) and [recovery prompts](#clean-up).

## Run a sandbox without internet access

In F2 → Extensions → Sandbox, set Sandbox network to None. Run
`/sandbox` and check for `network: none` before starting a new agent.
Changing the setting doesn't disconnect an existing sandbox.

The host still connects to the provider to transfer the repository and
bring the branch back. The sandbox needs `git` and `tar`, but no
internet access for either transfer. Choose an image with dependencies
already installed: the agent can't download packages or clone a remote
repository under None.

## Allow only specific sites

Set Sandbox network to Allowed sites and enter comma-separated domains
in Sandbox sites. An empty list means None. Include every host a fetch
needs, such as your package registry and any download hosts.

- [Docker Cloud](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/providers/docker-cloud/sites.ts)
  takes exact hostnames only. `github.com` doesn't include
  `api.github.com` or `codeload.github.com`. Wildcards, ports, URLs,
  IP addresses and CIDR ranges are rejected.
- [Daytona](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/providers/daytona/index.ts)
  receives the list as `network_policy.allow_domains`, for example
  `*.npmjs.org`.

svarness
[skips providers](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/setup/plan.ts)
that don't support the selected network or site list. `/sandbox` shows
why. If a provider rejects a list at creation, the sandbox fails to
open rather than falling back to Open (the provider's default access).

## Image probe

Run `/sandbox probe` to check configured images in the background. See
the tools found or the reason an image failed in `/sandbox` or the
Sandbox panel. The first listed image that passed wins. If none
passed, the first unprobed image is used. If all failed, the provider
is skipped.

Each
[probe](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/probe/run.ts)
opens a temporary sandbox and can incur charges. It requests None
where supported, otherwise Open. It checks for `git` and `tar`, lists
installed tools and deletes the sandbox.

Sandbox probe controls automatic checks at startup and after provider,
image, schedule or key changes:

- On change (default): check new images and images whose provider key
  changed.
- Daily or Weekly: also recheck results that old.
- Off: probe only on request. Existing results still count.

## Git history

The
[repository copy](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/hand/in.ts)
includes tracked files, uncommitted edits and untracked files Git
doesn't ignore. It uses your Git name and email for new commits, but
doesn't copy your remote or its credentials.

Normally the agent gets history up to `HEAD` and the default branch,
with local edits in a `svarness baseline` commit. Shallow clones,
large histories and failed
[Git bundles](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/hand/in-history.ts)
get a single baseline commit instead. The agent's notes say which.
Submodule contents aren't copied, and Git LFS history contains
pointers.

The
[returned branch](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/hand/commits.ts)
starts at your launch commit, excluding unrelated local edits. Commits
keep their IDs unless Git needs to replay them on that commit or
remove copied user files. Replay preserves authors, order and
messages, but not IDs or signatures. Uncommitted edits become a final
commit. If the agent replaces the starting history, only the final
file changes return.

## Clean-up

Run `/sandbox clean` from the original workspace after an interruption
or before disabling Sandbox. Disabling the extension doesn't delete
remote sandboxes. The command looks across sessions and skips agent
sandboxes in use here or in another svarness window.

Choose one sandbox or all. Esc leaves the selection untouched. Once
[recovery](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/agent-workspace.ts)
starts, Esc closes the progress panel without cancelling the work.

- svarness brings changes back on `agents/<name>` before deleting the
  sandbox. If the changes already came back, it only retries deletion.
- If the agent's edits conflict with your starting snapshot, resolve
  the conflict in the remote sandbox and retry `/sandbox clean`.
  Editing your local checkout doesn't change the saved snapshot.
- If the branch already exists, the provider fails or the starting
  snapshot is missing, svarness keeps the sandbox and reports why.
  Delete it at the provider only if you don't need its work.
- `svarness-probe-*` sandboxes hold no agent work and are deleted
  directly. An active probe from another window can appear here. Wait
  for it to finish before deleting it.

The interactive startup and `/reload` prompt only covers leftovers
labelled with the current session ID. Set Left-over sandbox prompt to
Do not prompt to turn it off. `/sandbox clean` still works.

## Cost

`/usage` shows
[sandbox time](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/setup/session.ts)
per agent, including time still running. The counter resets on
restart. Check the provider for actual charges.

- Sandboxes at once limits open agent sandboxes across providers. No
  cap (default) leaves concurrency to Agents at once.
- Sandbox longest life asks svarness to stop a sandbox after the
  chosen time, even mid-task. With Provider default, the extension
  requests a 24-hour limit for Docker Cloud and a 15-minute idle stop
  for Daytona. Stopping a sandbox isn't [deleting it](#clean-up).

## What a sandbox protects against

With the built-in providers, commands and file tools run on the remote
machine, not in your checkout. Even absolute paths and symlinks refer
to the sandbox's filesystem. The host keeps model and provider keys
out of the sandbox. Extension tools stay on the host.

## What it does not protect against

- Secrets in copied files or Git history go to the provider. Even with
  no internet access, the provider has the copy. With Open, the agent
  can send data anywhere the provider permits.
- With Sandbox user files Off (default), external instructions still
  reach the agent as text, but personal skills are omitted. Turning it
  on
  [copies](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/user-context.ts)
  external instruction files and skill folders into `.svarness-user/`.
  Check for secrets, including in symlink targets. The copy follows
  symlinks and skips files over 1 MiB or beyond 8 MiB in total. The
  agent's notes report omissions. The folder stays off the returned
  branch.
- The agent runs commands without waiting for review. Inspect the
  returned diff before merging or running the code locally.
