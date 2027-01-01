import type { SettingsStore } from '@svarness/store';
import { SvelteMap } from 'svelte/reactivity';
import type { ModelCatalog } from '../models/catalog.ts';

export const codex_windows = new Map([
	['openai-codex/gpt-6.3-astra', 872_000],
]);

type Target = { provider: string; model: string };

export const window_key = (id: string) => `context_window:${id}`;

export function context_windows(store?: SettingsStore) {
	const edits = new SvelteMap<string, string>();

	function for_model(provider: string, model: string) {
		const id = `${provider}/${model}`;

		const saved = edits.get(id) ?? store?.get_setting(window_key(id));

		return saved ? Number(saved) : codex_windows.get(id);
	}

	return {
		for_model,
		shown({ provider, model }: Target, catalog?: ModelCatalog) {
			const tokens =
				for_model(provider, model) ??
				catalog?.model(provider, model)?.context_window;

			return tokens ? String(tokens) : '';
		},
		save({ provider, model }: Target, input: string) {
			if (!provider || !model)
				throw new Error('Choose a model with /model first.');
			const id = `${provider}/${model}`;
			const value = input.trim();
			const tokens = Number(value);

			if (
				value &&
				(!/^\d+$/.test(value) ||
					!Number.isSafeInteger(tokens) ||
					tokens < 1)
			)
				throw new Error(
					'Enter a positive whole number of tokens or leave blank to reset.',
				);
			const limit = codex_windows.get(id);

			if (limit && tokens > limit)
				throw new Error(
					`Codex supports up to ${limit} tokens for this model.`,
				);
			store?.set_setting(window_key(id), value || undefined);
			edits.set(id, value);
		},
	};
}
