# @svarness/sandbox

## 0.4.1

### Patch Changes

- 05608c0: Show how to verify the Sandbox installation with
  `/extensions` after `/reload`.
- acf1b8f: Shorten the setup and usage guides for desktop sharing,
  sandboxed work and replaying tasks.

## 0.4.0

### Minor Changes

- 57c2ca5: Sandbox branches preserve the agent's commits, authors and
  messages. Any unfinished edits come back as a separate final commit.

### Patch Changes

- 0cd00b7: Keep unrelated uncommitted changes out of sandbox branches
  and pull requests. If Git cannot separate overlapping edits, the
  sandbox stays available for recovery instead of publishing a
  conflicted branch.

## 0.3.2

### Patch Changes

- 405f0c9: Point npm package pages, issue trackers and README links to
  the new svarness GitHub organisation.

## 0.3.1

### Patch Changes

- 734a33e: Show a package-specific preview image and short name in the
  extension catalogue.
- 4b78f65: Make extension shortcuts, report labels and error messages
  easier to scan.

## 0.3.0

### Minor Changes

- b2bac23: Update Agents, Collaboration, Sandbox and Workflows
  together with svarness 0.18.0 for the new extension API.

### Patch Changes

- fc94101: Show command results as themed reports. Update the CLI to
  svarness 0.18.0 or later first.
- 8a41a83: Keep sandbox transfers in the intended checkout even inside
  a Git hook. Update the CLI to svarness 0.18.0 or later first.

## 0.2.0

### Minor Changes

- b6aaf24: Manage sandbox settings and image probe results together in
  the extension’s F2 panel.

### Patch Changes

- 97ce06f: Update individual sandbox credentials without discarding
  keys for other providers.

## 0.1.0

### Minor Changes

- a543b93: Install this extension separately with `svarness install`
  and run `/reload` to use it in an open session.
