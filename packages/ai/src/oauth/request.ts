/**
 * Small HTTP helpers shared by the OAuth flows.
 *
 * Every call goes through `globalThis.fetch`, so tests drive the real request
 * code with a synthetic transport and no network. Nothing here logs, retries
 * or rewrites a request: each flow owns its own protocol details.
 */

import {
	is_object,
	number_of,
	text_of,
	type WireObject,
} from '../wire-values.ts';

export type OAuthResponse = {
	ok: boolean;
	status: number;
	status_text: string;
	/** Parsed JSON object body, when the body is a JSON object. */
	body: WireObject | undefined;
	/** Raw body text, for error messages. */
	text: string;
};

export type RequestOptions = {
	signal?: AbortSignal;
	timeout_ms?: number;
	headers?: Record<string, string>;
};

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/** `signal` bounded by `timeout_ms`, so a stalled request cannot hang login. */
export function request_signal(
	signal: AbortSignal | undefined,
	timeout_ms = DEFAULT_REQUEST_TIMEOUT_MS,
): AbortSignal {
	const timeout = AbortSignal.timeout(timeout_ms);

	return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function read_response(
	response: Response,
): Promise<OAuthResponse> {
	const text = await response.text().catch(() => '');
	let body: WireObject | undefined;

	if (text.trim()) {
		try {
			const parsed: unknown = JSON.parse(text);

			body = is_object(parsed) ? parsed : undefined;
		} catch {
			body = undefined;
		}
	}

	return {
		ok: response.ok,
		status: response.status,
		status_text: response.statusText,
		body,
		text,
	};
}

/** The request init these helpers build: headers are a plain name → value map. */
type PlainRequestInit = Omit<RequestInit, 'headers'> & {
	headers: Record<string, string>;
};

async function request(
	url: string,
	init: PlainRequestInit,
	options: RequestOptions,
): Promise<OAuthResponse> {
	const response = await globalThis.fetch(url, {
		...init,
		headers: { ...options.headers, ...init.headers },
		signal: request_signal(options.signal, options.timeout_ms),
	});

	return read_response(response);
}

/** POST an `application/x-www-form-urlencoded` body. */
export function post_form(
	url: string,
	fields: Record<string, string> | URLSearchParams,
	options: RequestOptions = {},
): Promise<OAuthResponse> {
	return request(
		url,
		{
			method: 'POST',
			headers: {
				accept: 'application/json',
				'content-type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams(fields).toString(),
		},
		options,
	);
}

/** POST a JSON body. */
export function post_json<T>(
	url: string,
	body: T,
	options: RequestOptions = {},
): Promise<OAuthResponse> {
	return request(
		url,
		{
			method: 'POST',
			headers: {
				accept: 'application/json',
				'content-type': 'application/json',
			},
			body: JSON.stringify(body),
		},
		options,
	);
}

/** GET expecting a JSON object. */
export function get_json(
	url: string,
	options: RequestOptions = {},
): Promise<OAuthResponse> {
	return request(
		url,
		{ method: 'GET', headers: { accept: 'application/json' } },
		options,
	);
}

const DETAIL_FIELDS = [
	'error_description',
	'detail',
	'message',
	'error',
] as const;

/** The most specific human-readable detail a JSON error body carries, if any. */
export function error_detail(
	body: WireObject | undefined,
): string | undefined {
	for (const field of DETAIL_FIELDS) {
		const value = body?.[field];
		const text = text_of(value)?.trim();

		if (text) return text;

		if (field === 'error' && is_object(value)) {
			const message = text_of(value.message)?.trim();

			if (message) return message;
		}
	}

	return undefined;
}

/** The OAuth error code a JSON body carries (`invalid_grant`, `slow_down`, ...). */
export function error_code(
	body: WireObject | undefined,
): string | undefined {
	return text_of(body?.error);
}

/** `: detail` when present, otherwise an empty string. */
export function detail_suffix(detail: string | undefined): string {
	return detail ? `: ${detail}` : '';
}

/** The Error `cause` names, or one wrapping it. */
export function to_error<T>(cause: T): Error {
	return cause instanceof Error ? cause : new Error(String(cause));
}

/** A required non-empty string field, or a thrown error naming the response. */
export function require_string(
	body: WireObject | undefined,
	field: string,
	label: string,
): string {
	const value = text_of(body?.[field]);

	if (value === undefined)
		throw new Error(`${label} response is missing ${field}`);

	return value;
}

/** A finite, strictly positive number field, or undefined. */
export function positive_number(
	body: WireObject | undefined,
	field: string,
): number | undefined {
	const value = number_of(body?.[field]);

	return value !== undefined && value > 0 ? value : undefined;
}

/** Credential expiry, with a skew so a request never starts on a token about to die. */
export function expiry_from_now(
	expires_in_seconds: number,
	skew_ms = 0,
): number {
	return Date.now() + expires_in_seconds * 1000 - skew_ms;
}
