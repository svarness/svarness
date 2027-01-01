# @svarness/mcp

## 0.4.0

### Minor Changes

- 8fb50e5: Remove legacy `deferred` and `codemode-deferred` exposure
  aliases from MCP config (use `codemode`, `direct`, or `hidden`).

## 0.3.1

### Patch Changes

- 9279a8b: Use `@svarness/mcp/client` on Node.js 22.19 or later. The
  Svarness CLI still requires Node.js 26.4 or later.

## 0.3.0

### Minor Changes

- d1ad30b: Use `"lazy": true` to start an MCP server on first use
  after initial discovery. The extension also supports resource-only
  servers, refreshes tools when servers report changes and exports a
  standalone Node client at `@svarness/mcp/client`.

## 0.2.0

### Minor Changes

- 0cf3b99: Code Mode scripts receive native JSON when an MCP server
  supplies structured content. Use the returned value directly instead
  of parsing the text. Text-only tools still return strings.
- fa21349: Reach MCP tools from codemode by default, so their
  definitions are no longer sent with every request. Set
  `"exposure": "direct"` on a server to declare its tools as before.

### Patch Changes

- 2db4e15: Use `•` as the only separator dot, matching the terminal
  style guide.

## 0.1.4

### Patch Changes

- 405f0c9: Point npm package pages, issue trackers and README links to
  the new svarness GitHub organisation.

## 0.1.3

### Patch Changes

- 734a33e: Show a package-specific preview image and short name in the
  extension catalogue.
- 4b78f65: Make extension shortcuts, report labels and error messages
  easier to scan.
- 4d59d37: Show Ask User, LSP and MCP by their familiar names in F2
  and the extension catalogue.

## 0.1.2

### Patch Changes

- fc94101: Show command results as themed reports. Update the CLI to
  svarness 0.18.0 or later first.

## 0.1.1

### Patch Changes

- 0c06778: Direct server calls use shorter display labels and
  expandable results without changing their tool names.
- 24a45e1: Protect stored OAuth credentials and wait for pending
  refreshes before signing out.

## 0.1.0

### Minor Changes

- a543b93: Install this extension separately with `svarness install`
  and run `/reload` to use it in an open session.
