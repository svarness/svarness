---
'svarness': minor
---

Svarness now uses its own model runtime. Direct Anthropic access
requires an API key. Replace a saved Claude subscription with
`/login`, or remove it with `/logout anthropic` before setting
`ANTHROPIC_API_KEY`. Other provider logins are unchanged.

Amazon Bedrock users need to install `@aws-sdk/client-bedrock-runtime`
alongside Svarness. Vertex AI users who sign in with Application
Default Credentials or a service account file need
`google-auth-library`. Neither SDK is installed by default.
