/**
 * Shared shape of one provider's OAuth support.
 *
 * `login` runs the interactive flow and returns the credential to store,
 * `refresh` exchanges the stored refresh token for a new credential, and
 * `authorize` derives request auth from a valid credential without side
 * effects. A flow never stores anything itself: the caller owns the store.
 */

import type {
	AuthInteraction,
	LoginOptions,
	ModelAuth,
	OAuthCredential,
} from '../types.ts';
import { text_of } from '../wire-values.ts';

/** Login callbacks with the abort signal the flows require. */
export type OAuthFlowInteraction = AuthInteraction & {
	signal: AbortSignal;
};

export type OAuthLoginOptions = LoginOptions & {
	/**
	 * Stable per-installation UUID. OpenAI sign-in sends it as the agent host id
	 * and refuses to continue without one.
	 */
	get_device_id?: () => string;
	/** Radius gateway base URL. */
	gateway?: string;
	/** Override the provider’s built-in public OAuth client ID. */
	client_id?: string;
	/**
	 * Override a flow's fixed loopback port (0 binds a free one). Tests use this;
	 * production callers leave it unset so the provider's registered port is used.
	 */
	callback_port?: number;
};

export type OAuthFlow = {
	login: (
		interaction: OAuthFlowInteraction,
		options: OAuthLoginOptions,
	) => Promise<OAuthCredential>;
	refresh: (
		credential: OAuthCredential,
		signal: AbortSignal,
	) => Promise<OAuthCredential>;
	authorize: (credential: OAuthCredential) => ModelAuth;
};

/** A stored member that must be a non-empty string. */
export function stored_string(
	credential: OAuthCredential,
	field: string,
	message: string,
): string {
	const value = text_of(credential[field]);

	if (value === undefined) throw new Error(message);

	return value;
}
