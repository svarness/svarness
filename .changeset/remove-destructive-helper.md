---
'svarness': minor
---

Remove `api.helpers.destructive` from `HarnessApi`. Extensions that
want to confirm or block risky shell commands can match patterns
directly in `api.on('tool_call')`.
