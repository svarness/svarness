import {
	approval_fields,
	display_fields,
	image_display_fields,
} from './fields.ts';

export const data_section = {
	id: 'data',
	title: 'Data and retention',
	hint: 'Database, sessions, logs',
	keys: [
		'database_path',
		'session_days',
		'undo_days',
		'retention_days',
		'retention_events',
	],
} as const;

export const settings_sections = [
	{
		id: 'model',
		title: 'Model',
		hint: 'Provider, thinking, role',
		keys: [
			'provider',
			'model',
			'thinking',
			'model_default',
			'speed',
			'classifier',
			'role',
		],
	},
	{
		id: 'trust',
		title: 'Trust and permissions',
		hint: 'Project trust, shell vars',
		keys: [...approval_fields.map((f) => f.key), 'shell_env'],
	},
	{
		id: 'turns',
		title: 'Turns and queue',
		hint: 'Delivery, names, suggestions',
		keys: ['steering_mode', 'follow_up_mode', 'suggest', 'auto_name'],
	},
	{
		id: 'context',
		title: 'Context and compaction',
		hint: 'Window, summaries, files',
		keys: [
			'context_window',
			'compaction',
			'compaction_keep',
			'context_sidecar',
			'project_context',
		],
	},
	{
		id: 'requests',
		title: 'Requests and caching',
		hint: 'Timeouts, retries, images',
		keys: [
			'prompt_cache',
			'request_timeout',
			'request_retries',
			'max_reply',
			'http_proxy',
			'block_images',
			'resize_images',
		],
	},
	data_section,
	{
		id: 'image_display',
		title: 'Image display',
		hint: 'Where to show, when to fetch',
		keys: image_display_fields.map((field) => field.key),
	},
	{
		id: 'appearance',
		title: 'Appearance',
		hint: 'Theme, Git, motion, title',
		keys: ['theme', ...display_fields.map((field) => field.key)],
	},
] as const;

export const extensions_section = {
	id: 'extensions',
	title: 'Extensions',
	hint: 'Switches and settings',
} as const;

export function section_of(key?: string) {
	if (key?.startsWith('extension:')) return extensions_section;

	return settings_sections.find((s) => s.keys.some((k) => k === key));
}
