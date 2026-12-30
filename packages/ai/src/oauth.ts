/**
 * OAuth sign-in for the providers whose subscription tokens this package can
 * obtain without an embedded secret.
 *
 * Every flow is a public client: PKCE, a loopback redirect or a device code.
 * Nothing here stores credentials — the caller persists what `oauth_login` and
 * `oauth_refresh` return.
 *
 * Three functions, one per stage:
 * - `oauth_login` runs the interactive flow.
 * - `oauth_refresh` exchanges the stored refresh token for a new credential.
 * - `oauth_authorize` derives request auth from a valid credential (synchronous,
 *   no network). `baseUrl` must be applied to the model and `headers` merged;
 *   `kimi-coding` has no api key at all.
 *
 * Providers without a flow here are not supported by substitution: an unknown
 * or unsupported id throws.
 */

import type { OAuthFlow, OAuthLoginOptions } from './oauth/flow.ts';
import { oauth_flow, oauth_flows } from './oauth/flows.ts';
import type {
	AuthInteraction,
	ModelAuth,
	OAuthCredential,
} from './types.ts';

export type { OAuthFlow, OAuthLoginOptions } from './oauth/flow.ts';

export type {
	AuthEvent,
	AuthInteraction,
	AuthPrompt,
	ModelAuth,
	OAuthCredential,
} from './types.ts';

export { credential_needs_refresh } from './oauth/expiry.ts';

const supported_ids = Object.keys(oauth_flows);

function flow_for(id: string): OAuthFlow {
	const flow = oauth_flow(id);

	if (!flow)
		throw new Error(
			`${id} has no OAuth sign-in here. Supported: ${supported_ids.join(', ')}.`,
		);

	return flow;
}

/** Whether this package can sign in to the provider id. */
export function supports_oauth(id: string): boolean {
	return oauth_flow(id) !== undefined;
}

/** Provider ids with a built-in flow, in table order. */
export function oauth_provider_ids(): readonly string[] {
	return supported_ids;
}

function abort_signal(signal: AbortSignal | undefined): AbortSignal {
	return signal ?? new AbortController().signal;
}

function stored_credential(
	id: string,
	credential: OAuthCredential,
): OAuthCredential {
	if (!credential || credential.type !== 'oauth')
		throw new Error(`${id} has no stored OAuth credential.`);

	return credential;
}

/**
 * Run the interactive sign-in and return the credential to store. Throws on a
 * cancelled sign-in, a provider error or a flow this installation cannot
 * complete (see each flow's documented requirements).
 */
export async function oauth_login(
	id: string,
	interaction: AuthInteraction,
	options: OAuthLoginOptions = {},
): Promise<OAuthCredential> {
	const flow = flow_for(id);
	const signal = abort_signal(interaction.signal);

	const client_id = options.client_id?.trim() || undefined;

	const credential = await flow.login(
		{ ...interaction, signal },
		{ ...options, client_id },
	);

	// Keep the override with the grant, even across process restarts.
	return client_id ? { ...credential, client_id } : credential;
}

/** Exchange the stored refresh token for a new credential. */
export async function oauth_refresh(
	id: string,
	credential: OAuthCredential,
	signal?: AbortSignal,
): Promise<OAuthCredential> {
	const flow = flow_for(id);

	const refreshed = await flow.refresh(
		stored_credential(id, credential),
		abort_signal(signal),
	);

	return credential.client_id
		? { ...refreshed, client_id: credential.client_id }
		: refreshed;
}

/**
 * Request auth for a stored credential: `apiKey` for the adapters that send a
 * bearer token, `headers` for the provider that sends its own, and `baseUrl`
 * for the provider that names a per-account endpoint.
 */
export function oauth_authorize(
	id: string,
	credential: OAuthCredential,
): ModelAuth {
	return flow_for(id).authorize(stored_credential(id, credential));
}
