/**
 * URL trust checks for values a provider sends back at login time.
 *
 * The verification URL from a device-code or authorization response is opened
 * with the platform URL handler, which would also launch a `file:` URL or a
 * custom protocol handler. Only plain web URLs may pass.
 */

import { is_string } from '../wire-values.ts';

/** The normalized `http:` or `https:` URL `value` names, or undefined. */
export function trusted_http_url<T>(value: T): string | undefined {
	if (!is_string(value) || !URL.canParse(value)) return undefined;

	const url = new URL(value);

	if (url.protocol !== 'https:' && url.protocol !== 'http:')
		return undefined;

	return url.href;
}

/** The normalized `https:` URL `value` names, or undefined. */
export function trusted_https_url<T>(value: T): string | undefined {
	const url = trusted_http_url(value);

	return url !== undefined && url.startsWith('https:')
		? url
		: undefined;
}
