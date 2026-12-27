---
'svarness': patch
---

Fix file reads and edits that failed when strict tool calls supplied
`null` for omitted optional arguments. Arguments that allow `null`
keep their value.
