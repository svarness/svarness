/**
 * PKCE (RFC 7636) verifier and S256 challenge.
 */

import { base64url_encode, random_bytes } from './random.ts';

export type PkcePair = {
	verifier: string;
	challenge: string;
};

/** A fresh verifier (43 base64url characters) and its SHA-256 challenge. */
export async function generate_pkce(): Promise<PkcePair> {
	const verifier = base64url_encode(random_bytes(32));

	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(verifier),
	);

	return {
		verifier,
		challenge: base64url_encode(new Uint8Array(digest)),
	};
}
