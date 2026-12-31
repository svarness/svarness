---
'svarness': minor
---

Store settings in `settings.json`, durable chat history in
`history.db`, and high-churn observability, usage and context data in
`observability.db` instead of a single `state.db`. Existing pre-v1
databases rotate safely to `.old`, and the legacy `session.legacy()`
extension API has been removed.
