import type { ExtensionPrivateFile } from 'svarness';
import type { McpOAuthSettings } from '../config.ts';
import { oauth_challenge, type OAuthChallenge } from './discovery.ts';
import { mcp_oauth_store } from './store.ts';
import { refresh_tokens } from './tokens.ts';

export type { OAuthChallenge } from './discovery.ts';

export { McpSignInCancelledError } from './loopback.ts';

export { sign_in_mcp, type McpSignInUi } from './sign-in.ts';

export type McpOAuthTarget = {
	name: string;
	url: string;
	settings: McpOAuthSettings;
};

export type McpAuthProvider = {
	token(): Promise<string | undefined>;
	settled(): Promise<void>;
	fetch: typeof globalThis.fetch;
};

export class McpOAuthAuthorizationRequiredError extends Error {
	constructor() {
		super('MCP OAuth authorization requires user interaction');
		this.name = 'McpOAuthAuthorizationRequiredError';
	}
}

const refresh_skew_ms = 30_000;

export function mcp_auth_provider(
	file: ExtensionPrivateFile,
	target: McpOAuthTarget,
	on_challenge: (challenge: OAuthChallenge) => void,
): McpAuthProvider {
	const store = mcp_oauth_store(file, target.name, target.url);
	let refreshing: Promise<string | undefined> | undefined;

	function refresh(stale: string, challenge?: OAuthChallenge) {
		return (refreshing ??= refresh_tokens(
			store,
			target.settings,
			stale,
			challenge,
		).finally(() => {
			refreshing = undefined;
		}));
	}

	async function settled() {
		await refreshing?.catch(() => undefined);
	}

	async function token() {
		await settled();
		const state = store.load();

		if (
			state?.tokens?.refresh_token &&
			state.tokensExpireAt !== undefined &&
			state.tokensExpireAt <= Date.now() + refresh_skew_ms
		) {
			// A failed early refresh need not prevent the old token working.
			await refresh(state.tokens.access_token).catch(() => undefined);

			return store.load()?.tokens?.access_token;
		}

		return state?.tokens?.access_token;
	}

	const authorized_fetch: typeof globalThis.fetch = async (
		input,
		init,
	) => {
		const request = new Request(input, init);

		if (request.url !== new URL(target.url).href)
			return fetch(request);
		request.signal.throwIfAborted();
		let access = await token();

		for (let attempt = 0; ; attempt++) {
			if (access)
				request.headers.set('Authorization', `Bearer ${access}`);

			const response = await fetch(
				attempt ? request : request.clone(),
			);

			if (response.status !== 401 && response.status !== 403)
				return response;
			const challenge = oauth_challenge(response.headers);
			const step_up = challenge.error === 'insufficient_scope';

			if (response.status === 403 && !step_up) return response;
			await response.body?.cancel();
			on_challenge(challenge);

			// A refresh cannot grant new scopes. Only explicit login opens a browser.
			if (attempt || !access || step_up)
				throw new McpOAuthAuthorizationRequiredError();
			access = await refresh(access, challenge);

			if (!access) throw new McpOAuthAuthorizationRequiredError();
		}
	};

	return { token, settled, fetch: authorized_fetch };
}
