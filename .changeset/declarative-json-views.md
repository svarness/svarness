---
'svarness': minor
---

Replace runtime Svelte template compilation in `create_view` with
validated JSON view trees. `create_view` now takes `name` and
`script`, and `ViewRecord` carries only `name`, `data` and optional
`error` (removing `template` and the on-disk compiled view cache).
