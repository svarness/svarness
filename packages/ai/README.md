# @svarness/ai

[![built with TypeScript](https://img.shields.io/badge/built%20with-TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![tested with Node.js](https://img.shields.io/badge/tested%20with-Node.js-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org/api/test.html)
[![npm version](https://img.shields.io/npm/v/@svarness/ai?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/ai)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Use the model catalogue, stream responses and authenticate providers
in Node.js 22.19 or later. The package is ESM with TypeScript
declarations. It does not install the Svarness CLI or read its
credential files.

## Install

```sh
npm install @svarness/ai
```

## Send a request

Set `OPENROUTER_API_KEY` and pass a model ID from
`models.get_models('openrouter')` as the first argument to this
script.

```js
import { Models, content_text } from '@svarness/ai';

const models = new Models();
const model = models.get_model('openrouter', process.argv[2]);
if (!model) throw new Error('Unknown OpenRouter model');

const stream = models.stream_simple(model, {
	messages: [
		{ role: 'user', content: 'Hello', timestamp: Date.now() },
	],
});
const reply = await stream.result();
if (reply.stopReason === 'error') throw new Error(reply.errorMessage);
console.log(content_text(reply.content));
```

Iterate `stream` with `for await` for incremental events. Pass
`apiKey`, `signal` or a custom `fetch` in the third argument to
`stream_simple`. An explicit key takes precedence over stored
credentials. For Fireworks, use provider `fireworks` and
`FIREWORKS_API_KEY`.

## Sign in from an application

`Models` uses an in-memory credential store by default. Pass a
`CredentialStore` as `credentials` to persist logins. Scope it to the
account using the application. The store holds one credential per
provider; its `modify` operation serializes updates, including token
rotation.

```ts
import {
	Models,
	type AuthInteraction,
	type CredentialStore,
} from '@svarness/ai';

async function connect(
	credentials: CredentialStore,
	ui: AuthInteraction,
) {
	const models = new Models({ credentials });
	await models.login('openrouter', 'oauth', ui);
	return models;
}
```

Implement `ui.notify` to display authorization links, device codes and
progress. `ui.prompt` returns the user's answer. Browser flows use a
local callback listener. `models.check_auth(id)` reports the
authentication source without making a request. `models.logout(id)`
deletes the stored credential. Requests through `Models` refresh
expiring credentials.

OAuth uses the same built-in client IDs as the Svarness CLI. To
override one, pass `client_id` in the fourth argument to
`models.login` or the third argument to `oauth_login`. For an
application-wide default, pass
`oauth_clients: new Map([['xai', 'my-client-id']])` to `new Models`.
An explicit login override takes precedence. Refresh reuses the saved
override before consulting the application's current configuration.

OpenRouter uses
[PKCE](https://openrouter.ai/docs/guides/overview/auth/oauth) without
a client ID. For `openai`, supply `get_device_id` returning the same
UUID for each sign-in on that installation. `agentName` is optional.
See
[OpenAI's integration guidance](https://developers.openai.com/siwc/token-sharing-open-source)
for deployment eligibility. The flow obtains credentials for model
requests; it does not validate user identity for signing in to your
application.

## Use OAuth without the model runtime

```ts
import {
	oauth_login,
	type AuthInteraction,
} from '@svarness/ai/oauth';

export function connect(ui: AuthInteraction) {
	return oauth_login('openrouter', ui);
}
```

`oauth_provider_ids()` lists the built-in flows. Store the complete
returned credential securely. When
`credential_needs_refresh(credential)` is true, call
`oauth_refresh(id, credential)` under a per-account lock and save the
returned credential before releasing the lock.
`oauth_authorize(id, credential)` returns the request's API key,
headers or base URL without a network call.
