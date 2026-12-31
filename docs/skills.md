---
title: Project context and skills
description:
  Where svarness finds project instructions and skills, how the model
  loads a skill, and the /skills and /context commands.
---

# Project context and skills

[Project context](../packages/model/src/context/agent/context.ts) is
read from disk at each reply. Turn Project context off in F2 to skip
project instructions and project `.agents/skills` folders. The default
is On. [Project trust](trust.md) controls project extensions, not
these files.

## Use a skill by name

Type `/skill:` and press Tab on a match. Add an optional request:

```text
/skill:check-fix Fix the empty search result
```

[The command](../packages/app/src/commands/skill-command.ts) sends the
skill instructions, their location and your request in one turn. It
works even for skills hidden from automatic selection. The transcript
shows the command and a skill receipt, not the whole file. During a
reply the command waits its turn.

## Save a workflow

After a useful turn, ask “Save what we just did as a workflow called
check-fix.” The model writes a project skill in
`.agents/skills/check-fix/SKILL.md`. Ask for a personal skill to use
it across projects in svarness. To share it with other harnesses, ask
for a shared personal skill in `~/.agents/skills/`. Check `/skills` on
the next turn; no reload is needed.

A skill describes when to use the procedure, what varies between runs,
the steps that worked and how to check the result. For example:

```markdown
---
name: check-fix
description: Use when fixing a bug with a reproducible failure.
---

1. Reproduce the reported failure with a focused test. If it passes,
   report what is missing before changing production code.
2. Make the smallest fix and rerun the same test.
3. Report the failing and passing results and any checks not run.
```

Ask “Use check-fix on the empty search result bug.” The model follows
instructions rather than replaying recorded shell commands. A skill
can also describe when to ask a [reviewer](agents.md) for a second
opinion or use a tool supplied by an
[extension](official-extensions.md). See
[Software factories](software-factories.md) for a team example.

When saving, reuse an existing matching skill in the requested scope
rather than creating a second one. Leave out transcripts, credentials,
one-off paths and unverified steps. Saving does not require running
the workflow again.

## Set a project preference

After a successful migration, ask “Always use that approach for
migrations in this project.” Ask to see the skill it saved. Its
`description` tells the model when to use it; the body gives the steps
and checks. The
[preference](../packages/model/src/context/agent/context.ts) guides
future replies without changing your default model.

To narrow it, say “Use this only for database migrations.” To remove
the preference but keep the skill, say “Only use it when I ask by
name.” You can also edit the description yourself. To test a different
approach on the original task,
[save a replay](workflows.md#save-a-replay).

## Where it reads

[Instructions](../packages/model/src/context/instruction-files.ts)
come first from `~/.agents/`, then from the workspace and its parents,
outermost first. The walk stops at your home folder, or at the
filesystem root for a workspace outside home.

- Each folder contributes the first readable file in this order:
  `AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md`,
  `CLAUDE.MD`.
- Links to the same file count once. In a nested Git worktree, the
  worktree's instructions replace a file of the same name in the main
  checkout.

[Skill discovery](../packages/model/src/context/agent/context.ts)
checks these locations in order. The first skill with a given name
wins. `/skills` reports name conflicts.

1. `.agents/skills/` in the workspace and each parent up to and
   including the nearest Git root. Outside Git, only the workspace.
2. `~/.config/svarness/skills/` for personal skills specific to
   svarness. If `XDG_CONFIG_HOME` is set, the directory is
   `$XDG_CONFIG_HOME/svarness/skills/` instead.
3. `~/.agents/skills/` for personal skills shared across harnesses.
4. Directories registered by
   [loaded extensions](extension-api.md#ship-skills-with-an-extension)
   with `api.register_skills`.

With Project context off, only the first location is skipped.

- A folder with `SKILL.md` is one skill. Its other files are not
  searched. Loose `.md` files directly in a skills folder also count
  if they have a description.
- Discovery follows links, skips hidden entries and `node_modules`,
  and reads `.gitignore`, `.ignore` and `.fdignore` inside the skills
  folders.
- The YAML frontmatter needs a nonempty `description`. The `name`
  defaults to the containing folder's name.
  `disable-model-invocation: true` omits it from the model's catalogue
  but keeps it available through `/skill:name`.

## What the model gets

- Instructions go into the system prompt as
  `<project_instructions path="...">`.
- `<available_skills>` lists each visible skill's name, description
  and location, not its body. Without a `read` tool the model gets no
  list.
- Reading a listed skill with `read` or `tools.workspace.read` in
  Codemode shows the
  [Skill loaded receipt](../apps/terminal/src/ui/skill-view.svelte)
  even in [compact activity](settings.md#appearance).
- [Sandbox paths](../packages/model/src/context/workspace-context.ts)
  point inside the sandbox. If an external file was not copied,
  instructions keep their text without a path and the skill list omits
  missing skills.

## Commands and setting

- `/skills` lists the skills found, their source, and which ones the
  model loaded this session.
- `/context` shows what fills the model's context, largest first, then
  lists the context files in the prompt, with sizes. See
  [Usage and telemetry](usage.md) for the breakdown.
- Both only read state, so they run while a reply is streaming.
- The offline demo has no project context; both commands say so.
