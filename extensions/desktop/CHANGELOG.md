# @svarness/desktop

## 0.1.2

### Patch Changes

- acf1b8f: Shorten the setup and usage guides for desktop sharing,
  sandboxed work and replaying tasks.

## 0.1.1

### Patch Changes

- a680a21: Match the other extension READMEs with package badges, the
  Svarness cover image and installation checks. No runtime changes.

## 0.1.0

### Minor Changes

- Let another extension request desktop control without enabling input
  for every agent. Ending its access leaves a manual session running.
- Add an optional Desktop extension with the native helper included
  for x64 Linux (Wayland) and x64 Windows (experimental). Use
  `/desktop view` for screenshots or `/desktop start` for screenshots,
  pointer and keyboard control. Windows shares all active monitors
  without a picker.
