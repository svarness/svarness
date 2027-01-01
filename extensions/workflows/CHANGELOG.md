# @svarness/workflows

## 0.4.0

### Minor Changes

- 8fb50e5: Remove unused `compare_offline` / `preview_comparison`
  benchmark exports and the static `/eval compare preview` command
  stub.

## 0.3.4

### Patch Changes

- acf1b8f: Shorten the setup and usage guides for desktop sharing,
  sandboxed work and replaying tasks.

## 0.3.3

### Patch Changes

- 2db4e15: Use `•` as the only separator dot, matching the terminal
  style guide.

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

## 0.2.0

### Minor Changes

- 3055da7: Preview offline comparisons of solo, parallel,
  room-coordinated and nested work with `/eval compare preview`.

### Patch Changes

- 7896fcd: Register the replay tool through the Harness API while
  retaining support for older hosts.
- 345bb1c: Use the harness capture API to save cases and list edited
  turns from `/eval`.
- 95d783d: Use the host’s supported replay actions when describing and
  validating workflow requests.

## 0.1.0

### Minor Changes

- a543b93: Install this extension separately with `svarness install`
  and run `/reload` to use it in an open session.
