---
title: MCP servers (mcp__ tools)
description:
  Connect to MCP servers from the terminal app; their tools are
  offered to the model as mcp__server__tool.
---

# MCP servers

If installed, the MCP extension connects to the servers in two config
files and offers their tools to the model. Turn off the whole
extension in [F2 → Extensions](settings.md#extensions) or use
[`/mcp`](#mcp) to turn off a single server.

## Config files

| File                             | Scope   |
| -------------------------------- | ------- |
| `~/.config/svarness/mcp.json`    | user    |
| `<workspace>/.svarness/mcp.json` | project |

The user path follows `XDG_CONFIG_HOME`, beside `auth.json`. Pi's
files under `~/.pi` are not read.

A project entry with the name of a user server that sets only
`enabled` and `timeout`, for example `{ "enabled": false }`, changes
those on the user's server; the rest of the user entry stays. Once the
folder is trusted such an entry may also set `exposure` and
`toolExposure`.

Any other project entry adds a server, or replaces the user's server
of that name, and needs project trust (see trust). Until the folder is
trusted such entries are skipped and listed in `/mcp`, and when
nothing has decided yet svarness asks once at start. `/trust` decides
later; the servers reload when the answer changes which load.

```json
{
	"mcpServers": {
		"files": {
			"command": "npx",
			"args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
			"env": { "LOG": "${LOG_LEVEL}" },
			"cwd": "."
		},
		"docs": {
			"url": "https://example.com/mcp",
			"headers": { "Authorization": "Bearer ${DOCS_TOKEN}" }
		},
		"tracker": {
			"url": "https://tracker.example.com/mcp",
			"oauth": { "scope": "read" }
		},
		"github": {
			"url": "https://api.githubcopilot.com/mcp/",
			"description": "GitHub issues, pull requests and code.",
			"exposure": "codemode",
			"toolExposure": {
				"search_code": "direct",
				"delete_*": "hidden"
			}
		},
		"off": { "command": "srv", "enabled": false }
	}
}
```

### MCP server transport and protocol

- stdio server: `command`, `args`, `env`, `cwd` (relative to the
  workspace; default the workspace).
- Streamable HTTP server: `url`, `headers` (static), `oauth` (see
  [Sign-in](#sign-in)).
- `type` is optional. Use `stdio` with `command`, or `http` or
  `streamable-http` with `url`. Legacy `sse` is not supported.
- `protocol` defaults to `auto`. Set it to `"2026-07-28"` to start
  with [stateless discovery](../extensions/mcp/src/rpc.ts) instead of
  `initialize`.

### MCP server options

- `enabled: false` lists the server in `/mcp` and does not connect it.
- `timeout` is the per-request timeout in seconds.
- `description`: what the server offers, in a sentence. It is the
  server's line in the system prompt (see [Exposure](#exposure)).
- `exposure` and `toolExposure`: how the model reaches the tools (see
  [Exposure](#exposure)).
- `${VAR}` in `env` and `headers` values and in `oauth.clientSecret`
  is replaced from the environment. A name that is not set makes the
  entry invalid.
- An invalid file or entry is skipped, listed in `/mcp`, and does not
  stop the other servers.

The [extension](../extensions/mcp/src/config.ts) checks each entry. A
stdio server runs the configured command with your user's rights; the
sandbox does not apply to it.

## Tools

By default servers connect in the background when the session starts.
Set `lazy` to `true` on a server to connect on demand after the first
successful discovery. The extension saves a private tool catalog under
`mcp-cache/` in the configuration directory. On a cache hit it offers
the tools without starting the server. First use connects and
refreshes the catalog before sending the call. This saves idle
processes but can make that call slower. Use `/mcp reconnect <server>`
to refresh now. Connected servers can also notify the client of tool
changes.

Each tool is named `mcp__<server>__<tool>` (at most 64 characters) and
takes the arguments of its MCP input schema. Text results go back to
the model as text; an image goes back as an image
(`ExtraToolResult.images`). A result's `structuredContent` becomes
`ExtraToolResult.data`, which a script receives as a value, and the
server's `outputSchema` becomes `ExtensionTool.outputSchema`, which
the host checks the data against. A tool error from the server is
returned as an error result, with no data. Code:
[extensions/mcp/src/tools.ts](../extensions/mcp/src/tools.ts).

For direct calls, the
[MCP extension](https://github.com/svarness/svarness/blob/main/extensions/mcp/src/session.ts)
requests an expandable row and a label without the `mcp__` prefix.
Expand the row to read masked output. Successful calls highlight a
complete JSON result. Errors open automatically. Calls inside a
codemode script share the script’s output row.

Source:
[packages/core/src/reply/telemetry.ts](../packages/core/src/reply/telemetry.ts),
[packages/presentation/src/commands/source.ts](../packages/presentation/src/commands/source.ts),
[packages/presentation/src/commands/fold.svelte.ts](../packages/presentation/src/commands/fold.svelte.ts).

## Exposure

A server's `exposure` decides how the model reaches its tools;
`toolExposure` sets it for single tools. Its keys are tool names as
the server lists them, or patterns where `*` matches any characters.
An exact name wins over patterns; among patterns the first match wins.
Same values and rules as Pi's `mcp.json`.

| Exposure   | The model                                                                                       |
| ---------- | ----------------------------------------------------------------------------------------------- |
| `direct`   | is declared the tool and can call it, also from codemode.                                       |
| `codemode` | is not declared the tool; codemode scripts call it as `tools.extensions.<name>(args)`. Default. |
| `hidden`   | cannot reach the tool.                                                                          |

A connected server is listed in the system prompt by its namespace
(`mcp__<server>`) and one line: the first line of `description`, else
of the instructions the server sent when it connected, cut at 250
characters. For a server with `codemode` tools the list says how to
call them from codemode. A server with both kinds of tool is listed
only there. A server whose tools are all `direct` is listed under
"These tool groups are declared to you; what each is for", only when
it has such a line, so the model learns what the server is for without
its tools' descriptions being repeated. The line appears once the
server is connected, so the system prompt changes then.

The default is `codemode`, so a server costs one line in the system
prompt, not the schema of every tool in each request.

## Call MCP tools from Codemode

The model's `codemode` tool can call every tool with `direct` or
`codemode` exposure as
`await tools.extensions.mcp__<server>__<tool>({...})`. The call
resolves to the server's `structuredContent` when the result carries
one, and to the result text otherwise. The model sees any images
beside the script's result, and the text has a line in place of each.
A tool error rejects with that text. `ALL_TOOLS` lists every tool the
script can call and `await describe_tool(name)` returns a tool's
description and TypeScript declaration, including its result type. The
server's request timeout also applies to calls made from
[codemode](commands.md#codemode). Code:
[packages/local/src/codemode.ts](../packages/local/src/codemode.ts).

## Resources

When a connected server offers resources, three tools are added for
all such servers. Each takes the server name:

- `list_mcp_resources` lists resources as JSON. With `server` it lists
  one page and `cursor` continues from `nextCursor`; without `server`
  it lists every resource of every server.
- `list_mcp_resource_templates` lists the URI templates of resources a
  server does not list directly, the same way.
- `read_mcp_resource` reads a resource by `server` and `uri`. Text
  goes back as text; an image or other binary content becomes a
  placeholder line.

Resources for MCP Apps (`ui://` URIs or `text/html;profile=mcp-app`)
are left out. A server with `hidden` exposure offers no resources. The
three tools are declared when one of the servers with resources has
`direct` exposure, and are reached from codemode only otherwise.
Listing and reading are retried once after an HTTP 408, 429 or 5xx;
tool calls are not.

## Calls

Every MCP tool call runs at once. To stop or ask before one, add an
extension that handles `tool_call` (see
[tool hooks](extension-api.md#handle-tools-and-results)).

## Sign-in

A remote server that answers 401 is shown as `needs sign-in` in
`/mcp`, and its tools are not offered until you sign in with
`/mcp login <server>`. The
[OAuth client](../extensions/mcp/src/oauth/sign-in.ts) finds the
authorization server from the MCP server, registers a client when none
is configured, opens the sign-in page in your browser and waits for
the redirect on a loopback address
(`http://127.0.0.1:<port>/callback`). When the browser runs on another
machine, as over SSH, paste the address the browser ended on into the
panel instead. Esc cancels.

Tokens are stored in `mcp-auth.json` beside `auth.json`, one entry per
server name and URL, so a trusted project server that reuses a user
server's name keeps its own sign-in. The file follows the same rules
(directory 0700, file 0600, owned by you, not a symlink). The
[log redactor](../packages/app/src/extensions/private/redactions.ts)
masks stored access and refresh tokens even when MCP is disabled or
absent. Tokens are refreshed when they expire; a refresh takes the
lock file `mcp-auth.json.lock` so two svarness processes do not
refresh at once.

A server whose `headers` set `Authorization` does not use OAuth; an
entry with both `Authorization` and `oauth` is invalid. The `oauth`
fields are optional:

| Field                   | Use                                                       |
| ----------------------- | --------------------------------------------------------- |
| `clientId`              | A client registered ahead; otherwise one is registered.   |
| `clientSecret`          | Its secret. `${VAR}` is replaced from the environment.    |
| `callbackPort`          | Fixed loopback port, for a client registered with it.     |
| `callbackUrl`           | Loopback redirect URI registered for `clientId`.          |
| `scope`                 | Scopes to ask for, space-separated.                       |
| `clientName`            | `client_name` for registration (default `svarness`).      |
| `clientRegistration`    | `auto` or `dcr`. `cimd` is refused: svarness has no CIMD. |
| `authServerMetadataUrl` | Authorization server metadata to use instead of discovery |

## /mcp

`/mcp` lists each server with its source, exposure, state
(`connecting`, `connected`, `cached`, `failed` with the error,
`disabled`, `needs sign-in`) and the number of tools that are not
hidden, then the entries that were skipped.

| Command                   | Does                                                     |
| ------------------------- | -------------------------------------------------------- |
| `/mcp reconnect <server>` | Closes the connection and connects again.                |
| `/mcp enable <server>`    | Connects a disabled server and saves it as on.           |
| `/mcp disable <server>`   | Closes it, takes its tools away and saves it as off.     |
| `/mcp login <server>`     | Opens the sign-in panel, then connects.                  |
| `/mcp logout <server>`    | Removes the stored tokens; an enabled server reconnects. |

Enable or disable a server here or in **F2 → Extensions → MCP**. The
choice is saved in the project's `mcp.json` if that project's entry or
override loaded, otherwise in the user file.

## Remove MCP credentials with /mcp logout

To sign out of MCP, run
[`/mcp logout <server>`](../extensions/mcp/src/commands.ts). This
removes local tokens without revoking them at the authorization
server. To stop the server reconnecting, use `/mcp disable <server>`.

## Not supported yet

`tool_search`, `describeNamespace()` in scripts, the full
`CallToolResult` in scripts, and prompts.
