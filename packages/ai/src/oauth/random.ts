/**
 * Random and base64url helpers for the OAuth flows.
 *
 * Only Web Crypto is used, so the same code works in Node and in a browser
 * worker; no `node:crypto` import and nothing executed at module load.
 */

const BASE64URL_ALPHABET =
	'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Cryptographically random bytes from the platform generator. */
export function random_bytes(count: number): Uint8Array {
	const bytes = new Uint8Array(count);
	crypto.getRandomValues(bytes);

	return bytes;
}

/** Unpadded base64url, the encoding OAuth PKCE and JWT segments use. */
export function base64url_encode(bytes: Uint8Array): string {
	let out = '';

	for (let index = 0; index < bytes.length; index += 3) {
		const first = bytes[index]!;
		const second = bytes[index + 1];
		const third = bytes[index + 2];

		out += BASE64URL_ALPHABET[first >> 2];
		out +=
			BASE64URL_ALPHABET[
				((first & 0b11) << 4) | ((second ?? 0) >> 4)
			];

		if (second === undefined) return out;

		out +=
			BASE64URL_ALPHABET[
				((second & 0b1111) << 2) | ((third ?? 0) >> 6)
			];

		if (third === undefined) return out;

		out += BASE64URL_ALPHABET[third & 0b111111];
	}

	return out;
}

/** Decode unpadded base64url to UTF-8 text, or undefined when the input is not base64url. */
export function base64url_decode(text: string): string | undefined {
	if (!/^[A-Za-z0-9_-]*$/.test(text)) return undefined;

	const padded = text.replace(/-/g, '+').replace(/_/g, '/');
	const remainder = padded.length % 4;

	if (remainder === 1) return undefined;

	try {
		return atob(padded + '='.repeat((4 - remainder) % 4));
	} catch {
		return undefined;
	}
}

/** A random base64url token of `bytes` bytes of entropy. */
export function random_token(bytes: number): string {
	return base64url_encode(random_bytes(bytes));
}

/** A random lowercase hex string of `bytes` bytes of entropy. */
export function random_hex(bytes: number): string {
	let out = '';

	for (const byte of random_bytes(bytes))
		out += byte.toString(16).padStart(2, '0');

	return out;
}

/** A random RFC 4122 version 4 UUID from the platform generator. */
export function random_uuid(): string {
	return crypto.randomUUID();
}

export const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
