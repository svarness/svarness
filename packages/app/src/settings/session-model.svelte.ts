import { thinking_values } from '@svarness/domain';
import type { History, SavedModel } from '@svarness/history';
import {
	effective_selection,
	nearest_thinking_level,
} from '@svarness/model';
import type { SettingsStore } from '@svarness/settings';
import type { ModelCatalog } from '../models/catalog.ts';

export const is_model_field = (
	key: string,
): key is keyof SavedModel =>
	key === 'provider' || key === 'model' || key === 'thinking';

export class SessionModel {
	value: SavedModel;
	readonly #store?: SettingsStore;
	#save?: (value: SavedModel) => void;
	#saved = false;

	catalog?: ModelCatalog;
	readonly override?: Pick<SavedModel, 'provider' | 'model'>;

	constructor(
		store?: SettingsStore,
		override?: SessionModel['override'],
	) {
		this.#store = store;
		this.override = override;
		this.value = $state.raw(this.#defaults());
	}

	effective(selection = this.value) {
		return this.resolved(
			effective_selection(selection, this.override),
		);
	}

	resolved(selection: SavedModel) {
		const { provider, model, thinking } = selection;
		const info = this.catalog?.model(provider, model);

		return info
			? {
					...selection,
					thinking: nearest_thinking_level(info.thinking, thinking),
				}
			: selection;
	}

	#defaults(): SavedModel {
		const thinking = this.#store?.getSetting('thinking');

		return {
			provider: this.#store?.getSetting('provider') ?? '',
			model: this.#store?.getSetting('model') ?? '',
			thinking:
				thinking_values.find((level) => level === thinking) ?? 'off',
		};
	}

	enter(
		history: History,
		workspace: string,
		id: string,
		resume = false,
	) {
		const stored = resume
			? history.selection.load(workspace, id)
			: undefined;

		this.value = stored ?? this.#defaults();
		this.#save = (value) =>
			history.selection.save(workspace, id, value);
		this.#saved = !!stored;

		if (resume) this.persist();
	}

	write_pending() {
		if (this.#saved || !this.#save) return;
		this.#save(this.value);

		return () => {
			this.#saved = true;
		};
	}

	persist() {
		const mark_saved = this.write_pending();
		mark_saved?.();
	}

	select(change: Partial<SavedModel>) {
		const next = { ...this.value, ...change };

		if (
			change.provider !== undefined &&
			change.provider !== this.value.provider
		)
			next.model = change.model ?? '';
		this.#save?.(next);
		this.value = next;
		this.#saved = !!this.#save;
	}

	save_default() {
		const { provider, model, thinking } = this.value;

		if (!model) throw new Error('Choose a model with /model first.');
		this.#store?.setSetting('provider', provider || undefined);
		this.#store?.setSetting('model', model);
		this.#store?.setSetting('thinking', thinking);

		return `Default for new sessions: ${provider}/${model} • thinking ${thinking}`;
	}
}
