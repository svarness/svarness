# @svarness/lsp

## 0.2.0

### Minor Changes

- 93b62fa: Call `lsp_diagnostics` from Code Mode to filter diagnostics
  by file or severity. The result distinguishes clean files from
  incomplete or failed checks.

### Patch Changes

- f2ac2f2: Count lines and columns from 1 in tool arguments, as the
  results do, so the model can pass a result straight to the next
  call.

## 0.1.3

### Patch Changes

- 737fe8f: Prevent late language server requests from crashing
  svarness after shutdown.
- 4703c2c: Restart a language server on the next request if it exits
  unexpectedly.
- ef18cb0: Use the project's native TypeScript 7 language server in
  trusted workspaces, including monorepos.
- 405f0c9: Point npm package pages, issue trackers and README links to
  the new svarness GitHub organisation.

## 0.1.2

### Patch Changes

- 734a33e: Show a package-specific preview image and short name in the
  extension catalogue.
- 4b78f65: Make extension shortcuts, report labels and error messages
  easier to scan.
- 4d59d37: Show Ask User, LSP and MCP by their familiar names in F2
  and the extension catalogue.

## 0.1.1

### Patch Changes

- 556cc6e: Show language server results using the shared change report
  format when available.

## 0.1.0

### Minor Changes

- a543b93: Install this extension separately with `svarness install`
  and run `/reload` to use it in an open session.
