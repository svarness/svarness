import type { Api, Model, SimpleStreamOptions } from '@svarness/ai';
import { proxied_fetch } from '@svarness/http';
import type { ModelAccess } from '../access/index.ts';
import { fast_mode, fast_payload } from './speed.ts';

export type RequestSettings = {
	fast_for?: (provider: string, model: string) => boolean;
	timeout_ms?: number;
	max_retries?: number;
	max_tokens?: number;
	proxy?: string;
};

export function transport_options(settings: RequestSettings) {
	const { timeout_ms, max_retries } = settings;
	const proxy = settings.proxy?.trim();

	return {
		...(timeout_ms !== undefined && { timeoutMs: timeout_ms }),
		...(max_retries !== undefined && { maxRetries: max_retries }),
		...(proxy && {
			env: { HTTP_PROXY: proxy, HTTPS_PROXY: proxy },
			fetch: proxied_fetch(proxy),
		}),
	};
}

export function request_options(
	settings: RequestSettings,
	chosen: Pick<Model<Api>, 'maxTokens'>,
): SimpleStreamOptions {
	const { max_tokens } = settings;

	return {
		...transport_options(settings),
		...(max_tokens !== undefined && {
			maxTokens: Math.min(max_tokens, chosen.maxTokens),
		}),
	};
}

export type Caching = {
	session?: string;
	retention: 'none' | 'short' | 'long';
};

export function with_request_settings(
	models: ModelAccess,
	read: {
		requests?: () => RequestSettings;
		caching?: () => Caching;
	},
): ModelAccess {
	return {
		...models,
		stream: (model, context, options) => {
			const { session, retention } = read.caching?.() ?? {};

			const settings = read.requests?.() ?? {};

			const stream: SimpleStreamOptions = {
				...request_options(settings, model),
				...options,
				...(session &&
					retention !== 'none' && { sessionId: session }),
				...(retention && { cacheRetention: retention }),
			};

			// Apply the resolved model's setting, including for side requests.
			const mode = fast_mode(model.provider, model.id);

			if (mode && settings.fast_for?.(model.provider, model.id))
				stream.onPayload = fast_payload(mode, options.onPayload);

			return models.stream(model, context, stream);
		},
	};
}
