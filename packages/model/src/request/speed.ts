import type { SimpleStreamOptions } from '@svarness/ai';
import * as v from 'valibot';

// Pi exposes no per-model Fast flag. Match the Codex catalogue and API Fast pricing:
// https://github.com/openai/codex/blob/main/codex-rs/models-manager/models.json
// https://developers.openai.com/api/docs/pricing?latest-pricing=fast
const codex_and_api = new Set([
	'gpt-6.3-astra',
	'gpt-6.2-astra',
	'gpt-6.2-sol',
	'gpt-6.1-sol',
	'gpt-6.1-terra',
	'gpt-6-astra',
	'gpt-6-sol',
	'gpt-6-luna',
	'gpt-5.6-sol',
	'gpt-5.6-terra',
	'gpt-5.6-luna',
	'gpt-5.5',
]);

const api_only = new Set([
	'gpt-5.4',
	'gpt-5.4-mini',
	'gpt-5.2',
	'gpt-5.1',
	'gpt-4.1',
	'gpt-4.1-mini',
	'gpt-4o',
	'gpt-4o-mini',
]);

export function fast_mode(provider: string, model: string) {
	if (provider === 'openai' || provider === 'openai-codex') {
		if (
			codex_and_api.has(model) ||
			(provider === 'openai' && api_only.has(model))
		)
			return 'priority';
	}

	// https://platform.claude.com/docs/en/build-with-claude/fast-mode
	if (provider === 'anthropic') {
		if (model === 'claude-opus-5-5') return 'fast';

		if (model === 'claude-opus-4-8' || model === 'claude-opus-5')
			return 'fast-beta';
	}
}

const request = v.object({
	model: v.string(),
	betas: v.optional(v.array(v.string())),
});

type PayloadHook = NonNullable<SimpleStreamOptions['onPayload']>;

export function fast_payload(
	mode: NonNullable<ReturnType<typeof fast_mode>>,
	previous?: PayloadHook,
): PayloadHook {
	return async (payload, chosen) => {
		const body = (await previous?.(payload, chosen)) ?? payload;

		if (!v.is(request, body)) return body;

		if (mode === 'priority')
			return { ...body, service_tier: 'priority' };

		if (mode === 'fast') return { ...body, speed: 'fast' };

		// The Anthropic SDK turns betas into a header. Keep Pi's other features.
		const betas = new Set(body.betas);
		betas.add('fast-mode-2026-02-01');

		return { ...body, speed: 'fast', betas: [...betas] };
	};
}
