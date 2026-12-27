import { catalog_data } from './catalog-data.ts';
import { is_context_overflow } from './helpers.ts';
import type { AssistantMessage, ProviderErrorKind } from './types.ts';
import {
	is_object,
	is_string,
	type WireObject,
} from './wire-values.ts';

const codes = new Map<string, ProviderErrorKind>([
	['invalid_api_key', 'authentication'],
	['authentication_error', 'authentication'],
	['unauthenticated', 'authentication'],
	['insufficient_quota', 'billing'],
	['billing_error', 'billing'],
	['billing_hard_limit_reached', 'billing'],
	['rate_limit', 'rate_limit'],
	['rate_limit_error', 'rate_limit'],
	['rate_limit_exceeded', 'rate_limit'],
	['permission_error', 'access'],
	['permission_denied', 'access'],
	['model_access_denied', 'access'],
	['model_not_found', 'model_unavailable'],
	['model_deprecated', 'model_unavailable'],
	['context_length_exceeded', 'context_overflow'],
	['model_context_window_exceeded', 'context_overflow'],
	['request_too_large', 'context_overflow'],
	['overloaded_error', 'service_unavailable'],
	['server_error', 'service_unavailable'],
	['unavailable', 'service_unavailable'],
]);

/** Keep only a recognised category, never a provider-supplied code or URL. */
export function error_kind(payload: WireObject) {
	const nested = is_object(payload.error) ? payload.error : undefined;

	for (const code of [
		nested?.code,
		payload.code,
		nested?.type,
		payload.type,
		nested?.status,
		payload.status,
	]) {
		if (!is_string(code)) continue;
		const kind = codes.get(code.toLowerCase());

		if (kind) return kind;
	}
}

/** A rejected request or an error frame in an otherwise successful stream. */
export class ProviderResponseError extends Error {
	readonly kind?: ProviderErrorKind;
	readonly status?: number;

	constructor(message: string, payload: WireObject, status?: number) {
		super(message);
		this.kind = error_kind(payload);
		this.status = status;
	}
}

const descriptions: [RegExp, ProviderErrorKind][] = [
	[
		/spending limit|unpaid invoices?|past invoices?|insufficient (?:funds|credits?)|credit balance is too low|billing hard limit/i,
		'billing',
	],
	[
		/invalid (?:api key|access token)|incorrect api key|authentication failed|expired (?:api key|access token)/i,
		'authentication',
	],
	[/rate limit|too many requests|throttling error/i, 'rate_limit'],
	[
		/no access to (?:this |the )?model|do not have access to|permission denied/i,
		'access',
	],
	[
		/model (?:not found|is unavailable|does not exist|has been deprecated)/i,
		'model_unavailable',
	],
	[
		/service (?:temporarily )?unavailable|server (?:is )?overloaded/i,
		'service_unavailable',
	],
];

const statuses = new Map<number, ProviderErrorKind>([
	[401, 'authentication'],
	[402, 'billing'],
	[403, 'access'],
	[413, 'context_overflow'],
	[429, 'rate_limit'],
	[500, 'service_unavailable'],
	[502, 'service_unavailable'],
	[503, 'service_unavailable'],
	[504, 'service_unavailable'],
]);

function classify(message: AssistantMessage, status?: number) {
	if (message.error_kind) return message.error_kind;

	if (is_context_overflow(message)) return 'context_overflow';

	for (const [pattern, kind] of descriptions) {
		if (pattern.test(message.errorMessage ?? '')) return kind;
	}

	return status === undefined ? undefined : statuses.get(status);
}

export function provider_failure(message: AssistantMessage) {
	const http = message.http_status;

	const status =
		http !== undefined &&
		Number.isInteger(http) &&
		http >= 400 &&
		http <= 599
			? http
			: undefined;

	const kind = classify(message, status);

	if (!kind && !status) return undefined;

	const entry = catalog_data.find(
		({ provider }) => provider.id === message.provider,
	);

	return { kind, status, provider: entry?.provider.name };
}
