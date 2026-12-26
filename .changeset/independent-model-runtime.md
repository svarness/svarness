---
'svarness': minor
---

Svarness now uses its own model runtime and keeps existing logins.
Amazon Bedrock users need to install `@aws-sdk/client-bedrock-runtime`
alongside Svarness. Vertex AI users who sign in with Application
Default Credentials or a service account file need
`google-auth-library`. Neither SDK is installed by default.
