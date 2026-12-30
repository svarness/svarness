/**
 * GitHub Copilot OAuth.
 *
 * A device-code sign-in against GitHub (github.com or a GitHub Enterprise
 * host) yields a GitHub token, which is exchanged for a short-lived Copilot
 * token. The Copilot token names the API proxy endpoint (or an enterprise one),
 * so `authorize` returns that base URL per credential.
 */

import type { OAuthCredential } from '../types.ts';
import {
	is_number,
	is_object,
	is_string,
	number_of,
	text_of,
	type WireObject,
} from '../wire-values.ts';
import {
	LOGIN_CANCELLED,
	abortable_sleep,
	poll_device_code,
} from './device-code.ts';
import { absolute_expiry } from './expiry.ts';
import type { OAuthFlow, OAuthFlowInteraction } from './flow.ts';
import { error_code, error_detail, to_error } from './request.ts';
import { trusted_http_url } from './trusted.ts';

/** Public OAuth client identifier of the published Copilot Chat editor integration; not a secret. */
const CLIENT_ID = 'Iv1.b507a08c87ecfe98';

const COPILOT_HEADERS = {
	'User-Agent': 'GitHubCopilotChat/0.35.0',
	'Editor-Version': 'vscode/1.107.0',
	'Editor-Plugin-Version': 'copilot-chat/0.35.0',
	'Copilot-Integration-Id': 'vscode-chat',
} satisfies Record<string, string>;

const COPILOT_API_VERSION = '2026-06-01';
const DEFAULT_DOMAIN = 'github.com';

type CopilotToken = {
	type: 'oauth';
	refresh: string;
	access: string;
	expires: number;
	enterpriseUrl?: string;
};

type ModelCatalog = {
	availableModelIds: string[];
	availableClassifierModelIds: string[];
	policyModelIds: string[];
};

function urls_for(domain: string) {
	return {
		device_code_url: `https://${domain}/login/device/code`,
		access_token_url: `https://${domain}/login/oauth/access_token`,
		copilot_token_url: `https://api.${domain}/copilot_internal/v2/token`,
	};
}

/** The hostname of a GitHub Enterprise URL or domain, or undefined when unusable. */
export function normalize_domain(input: string): string | undefined {
	const trimmed = input.trim();

	if (!trimmed) return undefined;

	try {
		const url = trimmed.includes('://')
			? new URL(trimmed)
			: new URL(`https://${trimmed}`);

		return url.hostname || undefined;
	} catch {
		return undefined;
	}
}

/** Copilot tokens carry `proxy-ep=proxy.<host>`; the API lives at `api.<host>`. */
function base_url_from_token(token: string): string | undefined {
	const match = token.match(/proxy-ep=([^;]+)/);

	if (!match?.[1]) return undefined;

	return `https://${match[1].replace(/^proxy\./u, 'api.')}`;
}

function copilot_base_url(
	token: string,
	enterprise_domain: string | undefined,
): string {
	const from_token = base_url_from_token(token);

	if (from_token) return from_token;

	if (enterprise_domain)
		return `https://copilot-api.${enterprise_domain}`;

	return 'https://api.individual.githubcopilot.com';
}

function enterprise_domain_from(
	credential: OAuthCredential,
): string | undefined {
	const value = text_of(credential.enterpriseUrl);

	return value === undefined ? undefined : normalize_domain(value);
}

type RetryPolicy = { max_retries: number; max_elapsed_ms: number };

async function fetch_with_rate_limit_retry(
	url: string,
	init: RequestInit,
	signal: AbortSignal,
	policy: RetryPolicy,
): Promise<Response> {
	const budget =
		policy.max_retries > 0 && policy.max_elapsed_ms > 0
			? AbortSignal.timeout(policy.max_elapsed_ms)
			: undefined;

	const request_signal = budget
		? AbortSignal.any([signal, budget])
		: signal;

	const deadline = budget
		? Date.now() + policy.max_elapsed_ms
		: undefined;

	for (let attempt = 0; ; attempt += 1) {
		const response = await globalThis.fetch(url, {
			...init,
			signal: AbortSignal.any([
				request_signal,
				AbortSignal.timeout(5000),
			]),
		});

		if (response.status !== 429 || attempt === policy.max_retries)
			return response;

		const retry_after = response.headers.get('retry-after');
		let delay_ms = 500 * 2 ** attempt;

		if (retry_after) {
			const seconds = Number.parseFloat(retry_after);

			delay_ms = Number.isNaN(seconds)
				? Date.parse(retry_after) - Date.now()
				: seconds * 1000;

			if (!Number.isFinite(delay_ms)) return response;
		}

		delay_ms = Math.max(0, delay_ms);

		if (deadline !== undefined && delay_ms >= deadline - Date.now())
			return response;

		await response.body?.cancel();
		await abortable_sleep(delay_ms, request_signal);
	}
}

function parse_model_catalog(
	catalog: WireObject | undefined,
	allow_policy_fallback: boolean,
): ModelCatalog {
	const data = catalog?.data;

	if (!Array.isArray(data))
		throw new Error('Invalid Copilot models response');

	const entries = data.flatMap((raw_item) => {
		if (!is_object(raw_item)) return [];

		const id = text_of(raw_item.id);

		if (id === undefined) return [];

		const capabilities = is_object(raw_item.capabilities)
			? raw_item.capabilities
			: undefined;

		const supports = is_object(capabilities?.supports)
			? capabilities.supports
			: undefined;

		if (supports?.tool_calls === false) return [];

		return [
			{
				id,
				type: text_of(capabilities?.type),
				picker_enabled: raw_item.model_picker_enabled === true,
				policy_state: text_of(
					is_object(raw_item.policy)
						? raw_item.policy.state
						: undefined,
				),
			},
		];
	});

	const enabled = (state: string | undefined) => state !== 'disabled';

	// Decision models are never picker-enabled; the catalog lists the ones the
	// account may call.
	const available_classifier_model_ids = entries
		.filter(
			(entry) =>
				entry.type === 'decisions' && enabled(entry.policy_state),
		)
		.map((entry) => entry.id);

	const picker_model_ids = entries
		.filter(
			(entry) => entry.picker_enabled && enabled(entry.policy_state),
		)
		.map((entry) => entry.id);

	const use_policy_fallback =
		allow_policy_fallback && picker_model_ids.length === 0;

	const available_model_ids =
		picker_model_ids.length > 0 || !allow_policy_fallback
			? picker_model_ids
			: entries
					.filter((entry) => entry.policy_state === 'enabled')
					.map((entry) => entry.id);

	const policy_model_ids = entries
		.filter(
			(entry) =>
				entry.policy_state === 'unconfigured' &&
				(entry.picker_enabled || use_policy_fallback),
		)
		.map((entry) => entry.id);

	return {
		availableModelIds: available_model_ids,
		availableClassifierModelIds: available_classifier_model_ids,
		policyModelIds: policy_model_ids,
	};
}

async function fetch_models(
	copilot_token: string,
	enterprise_domain: string | undefined,
	signal: AbortSignal,
	policy: RetryPolicy,
): Promise<ModelCatalog> {
	const base_url = copilot_base_url(copilot_token, enterprise_domain);

	// Some individual accounts report no picker flags despite enabled policies.
	const allow_policy_fallback =
		base_url === 'https://api.individual.githubcopilot.com';

	const response = await fetch_with_rate_limit_retry(
		`${base_url}/models`,
		{
			headers: {
				accept: 'application/json',
				authorization: `Bearer ${copilot_token}`,
				...COPILOT_HEADERS,
				'X-GitHub-Api-Version': COPILOT_API_VERSION,
			},
		},
		signal,
		policy,
	);

	if (!response.ok)
		throw new Error(
			`Copilot models request failed (HTTP ${response.status}): ${await response.text().catch(() => '')}`,
		);

	const catalog: unknown = await response.json();

	return parse_model_catalog(
		is_object(catalog) ? catalog : undefined,
		allow_policy_fallback,
	);
}

/** Enable one model for the account; best effort, rate limits are reported by the caller. */
async function enable_model(
	token: string,
	model_id: string,
	enterprise_domain: string | undefined,
	signal: AbortSignal,
): Promise<boolean> {
	const base_url = copilot_base_url(token, enterprise_domain);
	let response: Response;

	try {
		response = await fetch_with_rate_limit_retry(
			`${base_url}/models/${encodeURIComponent(model_id)}/policy`,
			{
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					authorization: `Bearer ${token}`,
					...COPILOT_HEADERS,
					'openai-intent': 'chat-policy',
					'x-interaction-type': 'chat-policy',
				},
				body: JSON.stringify({ state: 'enabled' }),
			},
			signal,
			{ max_retries: 2, max_elapsed_ms: 5000 },
		);
	} catch (error) {
		if (signal.aborted) throw error;

		return false;
	}

	if (response.status === 429)
		throw new Error(
			`Copilot model policy request failed (HTTP 429): ${await response.text().catch(() => '')}`,
		);

	return response.ok;
}

async function enable_models(
	token: string,
	model_ids: string[],
	enterprise_domain: string | undefined,
	signal: AbortSignal,
): Promise<string[]> {
	const enabled: string[] = [];

	for (const model_id of model_ids) {
		try {
			if (
				await enable_model(token, model_id, enterprise_domain, signal)
			)
				enabled.push(model_id);
		} catch (error) {
			if (signal.aborted) throw error;

			break;
		}
	}

	return enabled;
}

async function fetch_json(
	url: string,
	init: RequestInit,
	signal: AbortSignal,
): Promise<WireObject | undefined> {
	const response = await globalThis.fetch(url, {
		...init,
		signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
	});

	if (!response.ok)
		throw new Error(
			`${url} failed (HTTP ${response.status}): ${await response.text().catch(() => '')}`,
		);

	const parsed: unknown = await response.json();

	return is_object(parsed) ? parsed : undefined;
}

type DeviceFlow = {
	device_code: string;
	user_code: string;
	verification_uri: string;
	interval_seconds: number | undefined;
	expires_in_seconds: number;
};

async function start_device_flow(
	client_id: string,
	domain: string,
	signal: AbortSignal,
): Promise<DeviceFlow> {
	const { device_code_url } = urls_for(domain);

	const raw = await fetch_json(
		device_code_url,
		{
			method: 'POST',
			headers: {
				accept: 'application/json',
				'content-type': 'application/x-www-form-urlencoded',
				'User-Agent': COPILOT_HEADERS['User-Agent'],
			},
			body: new URLSearchParams({
				client_id,
				scope: 'read:user',
			}).toString(),
		},
		signal,
	);

	const device_code = raw?.device_code;
	const user_code = raw?.user_code;
	const verification_uri = raw?.verification_uri;
	const interval = number_of(raw?.interval);
	const expires_in = number_of(raw?.expires_in);

	if (
		!is_string(device_code) ||
		!is_string(user_code) ||
		!is_string(verification_uri) ||
		(raw?.interval !== undefined && interval === undefined) ||
		expires_in === undefined
	)
		throw new Error('Invalid GitHub device code response');

	const trusted = trusted_http_url(verification_uri);

	if (!trusted)
		throw new Error(
			'Untrusted verification_uri in device code response',
		);

	return {
		device_code,
		user_code,
		verification_uri: trusted,
		interval_seconds: interval,
		expires_in_seconds: expires_in,
	};
}

async function poll_access_token(
	client_id: string,
	domain: string,
	device: DeviceFlow,
	signal: AbortSignal,
): Promise<string> {
	const { access_token_url } = urls_for(domain);

	return poll_device_code<string>({
		interval_seconds: device.interval_seconds,
		expires_in_seconds: device.expires_in_seconds,
		wait_before_first_poll: true,
		signal,
		poll: async () => {
			const raw = await fetch_json(
				access_token_url,
				{
					method: 'POST',
					headers: {
						accept: 'application/json',
						'content-type': 'application/x-www-form-urlencoded',
						'User-Agent': COPILOT_HEADERS['User-Agent'],
					},
					body: new URLSearchParams({
						client_id,
						device_code: device.device_code,
						grant_type:
							'urn:ietf:params:oauth:grant-type:device_code',
					}).toString(),
				},
				signal,
			);

			const access_token = text_of(raw?.access_token);

			if (access_token !== undefined)
				return { status: 'complete', value: access_token };

			const code = error_code(raw);

			if (code === 'authorization_pending')
				return { status: 'pending' };

			if (code === 'slow_down')
				return {
					status: 'slow_down',
					interval_seconds: number_of(raw?.interval),
				};

			if (code)
				return {
					status: 'failed',
					message: `GitHub device flow failed: ${code}${error_detail(raw) ? `: ${error_detail(raw)}` : ''}`,
				};

			return {
				status: 'failed',
				message: 'Invalid device token response',
			};
		},
	});
}

async function copilot_token(
	github_token: string,
	enterprise_domain: string | undefined,
	signal: AbortSignal,
): Promise<CopilotToken> {
	const domain = enterprise_domain ?? DEFAULT_DOMAIN;
	const { copilot_token_url } = urls_for(domain);

	const raw = await fetch_json(
		copilot_token_url,
		{
			headers: {
				accept: 'application/json',
				authorization: `Bearer ${github_token}`,
				...COPILOT_HEADERS,
			},
		},
		signal,
	);

	const token = raw?.token;
	const expires_at = raw?.expires_at;

	if (!is_string(token) || !is_number(expires_at))
		throw new Error('Invalid Copilot token response');

	const credential: CopilotToken = {
		type: 'oauth',
		refresh: github_token,
		access: token,
		expires: absolute_expiry('github-copilot', expires_at * 1000),
	};

	if (enterprise_domain) credential.enterpriseUrl = enterprise_domain;

	return credential;
}

async function login(
	client_id: string,
	interaction: OAuthFlowInteraction,
): Promise<OAuthCredential> {
	const input = await interaction.prompt({
		type: 'text',
		message: 'GitHub Enterprise URL/domain (blank for github.com)',
		placeholder: 'company.ghe.com',
	});

	interaction.signal.throwIfAborted();

	const trimmed = input.trim();
	const enterprise_domain = normalize_domain(input);

	if (trimmed && !enterprise_domain)
		throw new Error('Invalid GitHub Enterprise URL/domain');

	const domain = enterprise_domain ?? DEFAULT_DOMAIN;

	const device = await start_device_flow(
		client_id,
		domain,
		interaction.signal,
	);

	interaction.notify({
		type: 'device_code',
		userCode: device.user_code,
		verificationUri: device.verification_uri,
		intervalSeconds: device.interval_seconds,
		expiresInSeconds: device.expires_in_seconds,
	});

	const github_token = await poll_access_token(
		client_id,
		domain,
		device,
		interaction.signal,
	);

	const token = await copilot_token(
		github_token,
		enterprise_domain,
		interaction.signal,
	);

	const models = await fetch_models(
		token.access,
		enterprise_domain,
		interaction.signal,
		{ max_retries: 2, max_elapsed_ms: 5000 },
	);

	let enabled_model_ids: string[] = [];

	if (models.policyModelIds.length > 0) {
		interaction.notify({
			type: 'progress',
			message: 'Enabling models...',
		});
		enabled_model_ids = await enable_models(
			token.access,
			models.policyModelIds,
			enterprise_domain,
			interaction.signal,
		);
	}

	return {
		...token,
		availableModelIds: [
			...new Set([...models.availableModelIds, ...enabled_model_ids]),
		],
		availableClassifierModelIds: models.availableClassifierModelIds,
	};
}

export const github_copilot_oauth: OAuthFlow = {
	async login(interaction, options) {
		try {
			return await login(options.client_id ?? CLIENT_ID, interaction);
		} catch (error) {
			if (interaction.signal.aborted)
				throw new Error(LOGIN_CANCELLED);

			throw to_error(error);
		}
	},

	async refresh(credential, signal) {
		const token = await copilot_token(
			credential.refresh,
			enterprise_domain_from(credential),
			signal,
		);

		const models = await fetch_models(
			token.access,
			enterprise_domain_from(credential),
			signal,
			{ max_retries: 0, max_elapsed_ms: 0 },
		);

		return {
			...token,
			availableModelIds: models.availableModelIds,
			availableClassifierModelIds: models.availableClassifierModelIds,
		};
	},

	authorize(credential) {
		return {
			apiKey: credential.access,
			baseUrl: copilot_base_url(
				credential.access,
				enterprise_domain_from(credential),
			),
		};
	},
};
