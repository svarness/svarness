---
'@svarness/sandbox': minor
---

Add `/sandbox secret` to save detached job secrets in the extension
secrets store, resolve `sandbox_run` `env_keys` from saved job secrets
before host env, and display saved provider keys and job secret names
in `/sandbox` and F2 → Sandbox.
