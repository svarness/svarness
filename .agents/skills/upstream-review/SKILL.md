---
name: upstream-review
# prettier-ignore
description: Use when reviewing models.dev catalogue changes, provider APIs, Pi fixes, OpenTUI releases or MCP revisions for their impact on svarness.
---

# Review upstream changes

Read the reference for the requested source. For a general review,
start with models.dev and report which sources you checked.

- [models.dev](references/models-dev.md): bundled models, rates and
  limits.
- [Provider APIs](references/providers.md): deprecations,
  authentication and streaming.
- [Pi](references/pi.md): fixes relevant to our own implementations.
- [OpenTUI](references/opentui.md): terminal rendering and input.
- [MCP](references/mcp.md): protocol and transport compatibility.

For dependency alerts use
[release](../release/SKILL.md#security-alerts-and-enterprise-review).

Compare the requested revision or latest published change with the
local version or recorded baseline. Trace relevant changes to a local
caller and test the same input offline. Distinguish fixes we already
receive from changes we need to make ourselves.

Report the range or snapshot, upstream link, local `file:line`, user
impact and evidence. Separate actionable findings from deliberate
differences and unverified behaviour. If nothing applies, say so.
Review only unless asked to make changes.
