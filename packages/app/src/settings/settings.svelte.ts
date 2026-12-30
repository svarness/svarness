import { default_queue_modes } from '@svarness/domain';
import { fast_mode } from '@svarness/model';
import {
	default_badge_style,
	spinners,
	theme_named,
	themes,
} from '@svarness/presentation';
import type { SettingsStore } from '@svarness/settings';
import { basename } from 'node:path';
import { SvelteMap } from 'svelte/reactivity';
import {
	thinking_levels,
	type ModelCatalog,
} from '../models/catalog.ts';
import { SectionFolds } from '../section-folds.svelte.ts';
import { approval_fields } from './approval-fields.ts';
import { compaction_fields } from './compaction-fields.ts';
import { context_windows } from './context-window.ts';
import { display_fields, theme_field } from './display-fields.ts';
import { ExtensionSettings } from './extension/settings.svelte.ts';
import {
	image_display_fields,
	image_fields,
} from './image-fields.ts';
import {
	default_retention_days,
	default_retention_events,
	observability_fields,
} from './observability-fields.ts';
import { on_off } from './options.ts';
import { queue_fields } from './queue-fields.ts';
import { request_fields } from './request-fields.ts';
import {
	SessionModel,
	is_model_field,
} from './session-model.svelte.ts';
import {
	storage_fields,
	type DatabaseView,
} from './storage-fields.ts';
import {
	parse_proxy,
	request_settings,
	turn_options_of,
} from './turn-settings.ts';

const speed_key = (provider: string, model: string) =>
	`speed:${provider}/${model}`;

const comma_list = (text: string) =>
	text
		.split(',')
		.map((entry) => entry.trim())
		.filter(Boolean);

export const fields = [
	theme_field(),
	...approval_fields,
	...compaction_fields,
	{
		key: 'prompt_cache',
		label: 'Prompt cache',
		hint: 'Ask the provider to reuse the start of a request for cheaper reads. Off stops Svarness from requesting caching. Providers may cache automatically or use a different duration.',
		kind: 'choice',
		options: [
			{ value: 'short', label: '5 minutes (default)' },
			{ value: 'long', label: '1 hour' },
			{ value: 'none', label: 'Off' },
		],
	},
	...request_fields,
	{
		key: 'context_sidecar',
		label: 'Context sidecar',
		hint: 'Store long shell and codemode results locally so the model can search them.',
		kind: 'choice',
		options: on_off,
	},
	{
		key: 'project_context',
		label: 'Project context',
		hint: 'Send project instructions and .agents/skills to the model. Off keeps personal files and skills from loaded extensions.',
		kind: 'choice',
		options: on_off,
	},
	{
		key: 'suggest',
		label: 'Next-prompt suggestion',
		hint: 'After each turn settles, ask the model once for a short prompt you might send next, shown as ghost text Tab takes. One extra request per turn.',
		kind: 'choice',
		options: on_off,
	},
	{
		key: 'auto_name',
		label: 'Name sessions',
		hint: 'After the first exchange settles, ask the model once for a short name for the session. A name you set with /name is kept. One extra request per session.',
		kind: 'choice',
		options: on_off,
	},
	...image_display_fields,
	...display_fields,
	{
		key: 'provider',
		label: 'Provider',
		hint: 'Where this session sends requests. /login adds a key or sign-in; environment keys also work.',
		kind: 'pick',
		placeholder: 'first set up',
	},
	{
		key: 'model',
		label: 'Model',
		hint: 'Model for this session. /model default saves it for new sessions. SVARNESS_MODEL overrides it.',
		kind: 'pick',
		placeholder: 'choose one',
	},
	{
		key: 'thinking',
		label: 'Thinking',
		hint: 'How much the model reasons in this session. Higher is slower and costs more.',
		kind: 'choice',
		options: thinking_levels,
	},
	{
		key: 'classifier',
		label: 'Classifier',
		hint: 'Extensions can send data to this model for classification. Requests may cost money. Use /login to add a provider. Shared across sessions.',
		kind: 'pick',
		placeholder: 'Off',
	},
	...image_fields,
	{
		key: 'shell_env',
		label: 'Hidden env vars',
		hint: 'Hide variables from local commands by name, comma-separated (*_DSN). None hidden by default.',
		kind: 'text',
		placeholder: 'none',
	},
	...queue_fields,
	...observability_fields,
	...storage_fields,
] as const;

export type Field = (typeof fields)[number];

export type PickKey = Extract<Field, { kind: 'pick' }>['key'];

export class Settings {
	#chosen = $state(themes[0].name);
	get theme() {
		return this.active_theme.name;
	}
	set theme(name: string) {
		this.#chosen = name;
	}
	git_status = $state('accent');
	git_diff = $state('off');
	activity_display = $state('compact');
	scroll = $state('on');
	badge_style = $state<string>(default_badge_style);
	diff_lines = $state('12');
	panel_width = $state('55');
	widget_width = $state('60');
	steering_mode = $state<string>(default_queue_modes.steering);
	follow_up_mode = $state<string>(default_queue_modes.follow_up);
	readonly windows: ReturnType<typeof context_windows>;
	get context_window() {
		return this.windows.shown(
			this.session_model.effective(),
			this.catalog,
		);
	}
	compaction = $state('pi');
	compaction_keep = $state('pi');
	#speeds = new SvelteMap<string, string>();
	fast_for = (provider: string, model: string) => {
		const key = speed_key(provider, model);

		const saved =
			this.#speeds.get(key) ?? this.#store?.getSetting(key);

		if (saved !== undefined) return saved === 'fast';

		return (
			provider === 'openai-codex' &&
			this.#store?.getSetting('codex_speed') === 'fast'
		);
	};
	get speed() {
		const { provider, model } = this.session_model.effective();

		return this.fast_for(provider, model) ? 'fast' : 'standard';
	}
	classifier = $state('');
	prompt_cache = $state('short');
	request_timeout = $state('pi');
	request_retries = $state('pi');
	max_reply = $state('pi');
	http_proxy = $state('');
	readonly extensions: ExtensionSettings;
	readonly session_model: SessionModel;
	get provider() {
		return this.session_model.value.provider;
	}
	get model() {
		return this.session_model.value.model;
	}
	get thinking() {
		return this.session_model.effective().thinking;
	}
	context_sidecar = $state('on');
	project_context = $state('on');
	project_trust = $state('ask');
	suggest = $state('off');
	auto_name = $state('on');
	show_images = $state('on');
	images_transcript = $state('on');
	images_composer = $state('on');
	images_files = $state('on');
	images_extensions = $state('on');
	remote_images = $state('click');
	reduce_motion = $state('off');
	splash = $state('on');
	desktop_notifications = $state('unfocused');
	notification_detail = $state('status');
	tab_title = $state('on');
	title_spinner = $state<string>(spinners[0].value);
	spinner_speed = $state('1000');
	retention_days = $state(default_retention_days);
	retention_events = $state(default_retention_events);
	database_path = $state('');
	session_days = $state('0');
	undo_days = $state('0');
	block_images = $state('off');
	resize_images = $state('off');
	folds = new SectionFolds();
	shell_env = $state('');
	database?: DatabaseView;
	hidden_env = $derived(
		comma_list(this.shell_env).filter(
			(entry) => !entry.startsWith('!'),
		),
	);
	turn_options = turn_options_of(this);
	requests = () => request_settings(this);

	use_database(view: DatabaseView) {
		this.database = view;
		this.database_path = view.saved ?? '';
	}

	#store?: SettingsStore;
	#workspace: string;
	get catalog() {
		return this.session_model.catalog;
	}
	set catalog(value: ModelCatalog | undefined) {
		this.session_model.catalog = value;
	}
	palettes = $state.raw(themes);
	add_themes(registered: typeof themes) {
		this.palettes = [...this.palettes, ...registered];
	}
	preview_theme = $state<string>();
	get active_theme() {
		return theme_named(
			this.preview_theme ?? this.#chosen,
			this.palettes,
		);
	}

	constructor(
		store?: SettingsStore,
		workspace = '',
		catalog?: ModelCatalog,
		model_override?: SessionModel['override'],
	) {
		this.extensions = new ExtensionSettings(store);
		this.session_model = new SessionModel(store, model_override);
		this.windows = context_windows(store);
		this.#store = store;
		this.#workspace = workspace;
		this.catalog = catalog;

		for (const field of fields) {
			if (
				is_model_field(field.key) ||
				field.key === 'context_window' ||
				field.key === 'speed'
			)
				continue;
			const saved = store?.getSetting(field.key);

			if (saved === undefined) continue;

			if (
				field.kind === 'choice' &&
				field.key !== 'theme' &&
				!field.options.some((o) => o.value === saved)
			)
				continue;
			this[field.key] = saved;
		}
	}

	get project() {
		return basename(this.#workspace);
	}

	set(key: Field['key'], value: string) {
		if (key === 'http_proxy') parse_proxy(value);

		if (key === 'context_window')
			return this.windows.save(this.session_model.effective(), value);

		if (key === 'speed') {
			const { provider, model } = this.session_model.effective();
			const id = speed_key(provider, model);
			this.#store?.setSetting(id, value);
			this.#speeds.set(id, value);

			return;
		}

		if (key === 'database_path') {
			this.database_path =
				this.database?.save(value.trim() || undefined) ?? '';

			return;
		}

		if (is_model_field(key))
			return this.session_model.select({ [key]: value });
		this[key] = value;
		this.#store?.setSetting(key, value || undefined);
	}

	get(key: Field['key']): string {
		return this[key];
	}

	choices(field: Field): readonly { value: string; label: string }[] {
		if (field.kind !== 'choice') return [];

		if (field.key === 'theme')
			return theme_field(this.palettes).options;

		if (field.key !== 'thinking' && field.key !== 'speed')
			return field.options;

		const { provider, model } = this.session_model.effective();

		if (field.key === 'speed')
			return fast_mode(provider, model) ? field.options : [];

		const levels =
			this.catalog?.model(provider, model)?.thinking ?? [];

		return field.options.filter((o) => levels.includes(o.value));
	}

	shown(field: Field): string {
		if (field.kind === 'pick')
			return this.describe(field.key) || field.placeholder;
		const value = this.get(field.key);

		if (field.kind === 'text') return value || field.placeholder;

		return (
			field.options.find((o) => o.value === value)?.label ?? value
		);
	}

	describe(key: PickKey): string {
		if (key !== 'provider') return this[key];

		return this.provider
			? (this.catalog?.provider_name(this.provider) ?? this.provider)
			: '';
	}
}
