import type { ExtensionStorage } from '@svarness/domain/harness-api';
import type { SettingsStore } from '@svarness/store';

function memory_store(): SettingsStore {
	const values = new Map<string, string>();

	return {
		get_setting: (key) => values.get(key),
		set_setting(key, value) {
			if (value === undefined) values.delete(key);
			else values.set(key, value);
		},
	};
}

export function extension_storage(
	store: SettingsStore = memory_store(),
) {
	return (id: string, signal: AbortSignal): ExtensionStorage => {
		function key(name: string) {
			signal.throwIfAborted();

			return `extension-storage:${JSON.stringify([id, name])}`;
		}

		return {
			get(name) {
				const saved = store.get_setting(key(name));

				return saved === undefined ? undefined : JSON.parse(saved);
			},
			set(name, value) {
				const saved = JSON.stringify(value);
				store.set_setting(key(name), saved);
			},
			delete(name) {
				store.set_setting(key(name), undefined);
			},
		};
	};
}
