# Review provider APIs

Start with the affected provider's dated notices, such as the
[OpenAI](https://developers.openai.com/api/docs/changelog),
[Claude](https://platform.claude.com/docs/en/release-notes/overview)
or [Gemini](https://ai.google.dev/gemini-api/docs/changelog)
changelog. Record the affected endpoint, deployment and effective
date. A shared model ID does not establish which API a gateway
implements.

Trace the model's API through
[adapter selection](../../../../packages/ai/src/adapters.ts). Compare
a request and response fixture for the changed behaviour, including
streaming events, tool calls or usage reporting as relevant. For
sign-in changes follow [OAuth](../../../../packages/ai/src/oauth.ts)
through
[model access](../../../../packages/model/src/access/index.ts).

Run `pnpm --filter @svarness/ai test`. Distinguish fixture coverage
from a live provider check. Route metadata-only changes to the
[models.dev review](models-dev.md).
