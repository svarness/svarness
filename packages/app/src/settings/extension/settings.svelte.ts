import type {
	ExtensionSettingsGroup,
	ExtensionToggle,
} from '@svarness/domain/harness-api';
import type { SettingsStore } from '@svarness/store';
import { SvelteMap } from 'svelte/reactivity';
import { extension_storage } from '../../extensions/storage.ts';
import {
	extension_choices,
	group_key,
	type ExtensionRow,
} from './choices.svelte.ts';

type ExtensionSwitch = {
	id: string;
	label: string;
	display?: string;
	hint: string;
	active: boolean;
	enabled: boolean;
};

const switch_key = (id: string) => `extension:${id}`;

export type SettingsGroup = Pick<
	ExtensionSettingsGroup,
	'key' | 'label' | 'hint' | 'empty' | 'on_change'
> & {
	kind: 'group';
	id: string;
	readonly fields: readonly ExtensionRow[];
	readonly rows: readonly ExtensionToggle[];
	readonly report: readonly string[];
};

export class ExtensionSettings {
	readonly groups = new SvelteMap<string, SettingsGroup>();
	readonly storage: ReturnType<typeof extension_storage>;
	readonly #store?: SettingsStore;
	readonly #switches = new SvelteMap<string, ExtensionSwitch>();
	readonly #choices = new SvelteMap<
		string,
		readonly ExtensionRow[]
	>();

	constructor(store?: SettingsStore) {
		this.#store = store;
		this.storage = extension_storage(store);
	}

	active(id: string): boolean {
		return (
			this.#switches.get(id)?.active ??
			this.#store?.getSetting(switch_key(id)) !== 'off'
		);
	}

	add(
		id: string,
		label: string,
		hint: string,
		display?: string,
	): boolean {
		const active = this.active(id);

		if (!this.#switches.has(id))
			this.#switches.set(id, {
				id,
				label,
				display,
				hint: display ? `${label} • ${hint}` : hint,
				active,
				enabled: active,
			});

		return active;
	}

	get list(): readonly ExtensionSwitch[] {
		return Array.from(this.#switches.values());
	}

	toggle(id: string) {
		const row = this.#switches.get(id);

		if (!row) return;

		const enabled = !row.enabled;
		this.#store?.setSetting(
			switch_key(id),
			enabled ? undefined : 'off',
		);
		this.#switches.set(id, { ...row, enabled });
	}

	add_group(id: string, group: ExtensionSettingsGroup) {
		const key = group_key(id, group.key);

		if (this.groups.has(key))
			throw new Error(`Duplicate settings group: ${group.key}.`);

		const choices = this.#choices;
		let rows = $state.raw<readonly ExtensionToggle[]>([]);
		let report = $state.raw<readonly string[]>([]);
		let active = true;

		const stop = group.subscribe((next, lines = []) => {
			if (!active) return;
			rows = [...next];
			report = [...lines];
		});

		const { label, hint, empty } = group;

		this.groups.set(key, {
			kind: 'group',
			id,
			key,
			label,
			hint,
			empty,
			on_change: group.on_change?.bind(group),
			get fields() {
				return (
					choices.get(id)?.filter((row) => row.group === key) ?? []
				);
			},
			get report() {
				return report;
			},
			get rows() {
				return rows;
			},
		});

		return () => {
			active = false;
			this.groups.delete(key);
			stop();
		};
	}

	choices(id: string, deliver = (run: () => void) => run()) {
		return extension_choices(
			id,
			this.#store,
			(rows) => {
				for (const { group } of rows)
					if (group && !this.groups.has(group))
						throw new Error(`Unknown settings group: ${group}.`);

				if (rows.length) this.#choices.set(id, rows);

				return () => {
					if (this.#choices.get(id) === rows)
						this.#choices.delete(id);
				};
			},
			(group, key) => {
				const changed = this.groups.get(group)?.on_change;

				if (changed) deliver(() => changed(key));
			},
		);
	}

	get rows(): ExtensionRow[] {
		return this.list.flatMap(
			({ id, label, display, hint, active, enabled }) => {
				const pending = active !== enabled;
				const value = enabled ? 'On' : 'Off';

				return [
					{
						kind: 'extension' as const,
						id,
						key: switch_key(id),
						label: display ?? label,
						hint: pending
							? `Pending: ${value} after /reload. ${hint}`
							: hint,
						value: pending ? `${value}*` : value,
						cycle: () => this.toggle(id),
					},
					...(this.#choices.get(id)?.filter((row) => !row.group) ??
						[]),
				];
			},
		);
	}
}
