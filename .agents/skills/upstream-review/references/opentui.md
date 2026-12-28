# Review OpenTUI

Compare the resolved versions in
[the lockfile](../../../../pnpm-lock.yaml) with the proposed or
published versions of
[OpenTUI core](https://github.com/anomalyco/opentui/releases) and the
[Svelte renderer](https://github.com/paoloricciuti/opentui-svelte).
Check which layer handles the changed behaviour before proposing a
local workaround.

Trace the affected
[terminal primitives](../../../../apps/terminal/src/primitives/). For
input changes, replay the key or paste and check focus, cursor
position and submitted text. For layout changes, resize the same
transcript and compare wrapping, clipping and scroll position. Use
[ui-check](../../ui-check/SKILL.md#terminal) for the running demo and
test renders. State which versions you actually exercised.
