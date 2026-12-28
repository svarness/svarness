# Review MCP

Compare the requested
[protocol revision](https://modelcontextprotocol.io/specification/latest)
with the [versions](../../../../extensions/mcp/src/versions.ts) and
[negotiation paths](../../../../extensions/mcp/src/rpc.ts) in the MCP
extension. Separate published requirements from proposals and optional
capabilities from changes affecting every connection.

Trace the affected transport through
[stdio](../../../../extensions/mcp/src/stdio.ts) or
[HTTP](../../../../extensions/mcp/src/http.ts) to the
[client](../../../../extensions/mcp/src/client.ts). Check what an
older server sees as well as the new behaviour. Use the extension's
test servers to exercise discovery, cancellation or session handling
as applicable. Run `pnpm --filter @svarness/mcp test`.
