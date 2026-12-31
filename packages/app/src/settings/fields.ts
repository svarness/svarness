import {
	resize_base64_bytes,
	resize_side_pixels,
	type ImageArea,
	type ImagePolicy,
} from '@svarness/domain';
import {
	badge_styles,
	spinner_speeds,
	spinners,
	splash_choices,
	themes,
} from '@svarness/presentation';
import {
	database_location,
	retention_days,
	retention_events,
	save_database_path,
	saved_database_path,
	type DatabaseLocation,
	type DatabaseSource,
} from '@svarness/store';
import { widget_widths } from '../widgets/pins.ts';
import type { Settings } from './settings.svelte.ts';

export const on_off = [
	{ value: 'on', label: 'On' },
	{ value: 'off', label: 'Off' },
] as const;

export const approval_fields = [
	{
		key: 'project_trust',
		label: 'Project trust',
		kind: 'choice',
		hint: "Whether a folder's extensions load: ask once per folder, always, or never. /trust decides for this folder; --approve or --no-approve for one run.",
		options: [
			{ value: 'ask', label: 'Ask' },
			{ value: 'always', label: 'Always' },
			{ value: 'never', label: 'Never' },
		],
	},
] as const;

export type ApprovalKey = (typeof approval_fields)[number]['key'];

const together = { value: 'all', label: 'All together' } as const;

const single = {
	value: 'one-at-a-time',
	label: 'One at a time',
} as const;

export const queue_fields = [
	{
		key: 'steering_mode',
		label: 'Steering delivery',
		hint: 'Deliver steering messages together at the next tool step or one per step.',
		kind: 'choice',
		options: [together, single],
	},
	{
		key: 'follow_up_mode',
		label: 'Queue delivery',
		hint: 'After a reply, send queued messages one per turn or all together. Ctrl+Enter always sends them together. Commands run separately.',
		kind: 'choice',
		options: [single, together],
	},
] as const;

export const default_retention_days = String(retention_days);

export const default_retention_events = String(retention_events);

export const observability_fields = [
	{
		key: 'retention_days',
		label: 'Keep events for',
		hint: 'Observability events older than this are deleted at startup, and so are the eval run labels of that age. No limit keeps them until the count below is passed.',
		kind: 'choice',
		options: [
			...['7', '14', '30', '90', '180', '365'].map((n) => ({
				value: n,
				label: `${n} days`,
			})),
			{ value: '0', label: 'No limit' },
		],
	},
	{
		key: 'retention_events',
		label: 'Most events kept',
		hint: 'Only the newest events up to this many are kept; the rest are deleted at startup. Longer histories make the log file larger.',
		kind: 'choice',
		options: ['10000', '100000', '500000', '1000000'].map((n) => ({
			value: n,
			label: Number(n).toLocaleString('en-US'),
		})),
	},
] as const;

export const compaction_fields = [
	{
		key: 'context_window',
		label: 'Context window',
		hint: 'Tokens available for input and reply for this provider and model. Applies on the next request. Blank restores the default. Larger contexts can cost more.',
		kind: 'text',
		placeholder: 'Model default',
	},
	{
		key: 'compaction',
		label: 'Compact automatically',
		hint: "Once fewer than this many tokens of the model's window are left, also in the middle of a turn, the model summarises the older conversation and the latest part stays as it is (see Keep when compacting). One extra request each time, billed for the turns it reads (see /usage). /compact does it now.",
		kind: 'choice',
		options: [
			{ value: 'pi', label: '16k left (default)' },
			{ value: '32768', label: '32k left' },
			{ value: '65536', label: '64k left' },
			{ value: 'off', label: 'Off' },
		],
	},
	{
		key: 'compaction_keep',
		label: 'Keep when compacting',
		hint: 'Recent tokens a compaction leaves as they are instead of summarising. A longer turn keeps its request and its latest tool calls. More keeps more detail, and leaves less room for the summary to free.',
		kind: 'choice',
		options: [
			{ value: 'pi', label: '20k kept (default)' },
			{ value: '10000', label: '10k kept' },
			{ value: '40000', label: '40k kept' },
			{ value: '80000', label: '80k kept' },
		],
	},
] as const;

export const request_fields = [
	{
		key: 'speed',
		label: 'Speed',
		hint: 'Fast costs more or uses more of your allowance. Availability depends on your plan. Saved for this provider and model.',
		kind: 'choice',
		options: [
			{ value: 'standard', label: 'Standard' },
			{ value: 'fast', label: 'Fast' },
		],
	},
	{
		key: 'request_timeout',
		label: 'Request timeout',
		hint: 'How long to wait for the provider to answer a model request before it fails. Default: no explicit timeout, so the provider and network limits decide. A slow reasoning model may need a long wait.',
		kind: 'choice',
		options: [
			{ value: 'pi', label: 'Default' },
			...[
				['60000', '1 minute'],
				['120000', '2 minutes'],
				['300000', '5 minutes'],
				['600000', '10 minutes'],
				['1800000', '30 minutes'],
			].map(([value, label]) => ({ value, label })),
		],
	},
	{
		key: 'request_retries',
		label: 'Request retries',
		hint: 'How many times to retry a network error, rate limit or server error, including side requests. Default: 2. The AWS SDK uses its own retry policy.',
		kind: 'choice',
		options: [
			{ value: 'pi', label: '2 retries' },
			{ value: '0', label: 'None' },
			...['1', '4', '8'].map((n) => ({ value: n, label: n })),
		],
	},
	{
		key: 'max_reply',
		label: 'Max reply length',
		hint: "Most tokens the model may write in one reply, thinking included. Default: the provider's output limit, reduced to fit the space left in the context window. A reply cut off at the limit ends there.",
		kind: 'choice',
		options: [
			{ value: 'pi', label: 'Model max' },
			...['4096', '8192', '16384', '32768'].map((n) => ({
				value: n,
				label: `${Number(n) / 1024}k tokens`,
			})),
		],
	},
	{
		key: 'http_proxy',
		label: 'HTTP proxy',
		hint: 'http:// or https:// URL that model requests go through. Blank uses the HTTP_PROXY and HTTPS_PROXY environment variables. The URL is saved as typed, so a password in it is saved with your settings.',
		kind: 'text',
		placeholder: 'none',
	},
] as const;

export type DatabaseView = {
	location: DatabaseLocation;
	saved?: string;
	save(path: string | undefined): string | undefined;
};

export function database_view(
	location: DatabaseLocation = database_location(),
): DatabaseView {
	return {
		location,
		saved: saved_database_path(),
		save: (path) => {
			save_database_path(path);

			return saved_database_path();
		},
	};
}

const source_label: Record<DatabaseSource, string> = {
	environment: 'the SVARNESS_DB_PATH environment variable',
	saved: 'the saved setting',
	default: 'the default',
};

const days_options = (days: string[]) =>
	days.map((n) => ({ value: n, label: `${n} days` }));

export const storage_fields = [
	{
		key: 'database_path',
		label: 'Database folder',
		hint: 'Folder for history.db and observability.db. Used from /reload or the next start; existing files are not moved or copied. SVARNESS_DB_PATH overrides it.',
		kind: 'text',
		placeholder: 'default',
	},
	{
		key: 'session_days',
		label: 'Keep sessions for',
		hint: 'Sessions not used for this long are deleted at startup, with their turns, messages and usage rows. Never the open session, one with a pinned widget, or one whose agent was used inside the limit. Forever deletes nothing. Run /storage compact to shrink the file afterwards.',
		kind: 'choice',
		options: [
			...days_options(['30', '90', '180', '365']),
			{ value: '0', label: 'Forever' },
		],
	},
	{
		key: 'undo_days',
		label: 'Keep undo data for',
		hint: "A turn's saved file contents, which /undo and diffs read, are dropped at startup from sessions not used for this long; the session stays. Forever keeps them as long as the session.",
		kind: 'choice',
		options: [
			...days_options(['7', '30', '90', '180']),
			{ value: '0', label: 'Forever' },
		],
	},
] as const;

export function row_hint(
	row: { key?: string; hint: string },
	view: DatabaseView | undefined,
) {
	if (row.key !== 'database_path' || !view) return row.hint;

	const { path, source } = view.location;

	return `${row.hint} In use: ${path}, from ${source_label[source]}.`;
}

export const image_fields = [
	{
		key: 'block_images',
		label: 'Block images',
		hint: 'Send no images to the model: attached ones and those tools return become a note that images are blocked.',
		kind: 'choice',
		options: on_off,
	},
	{
		key: 'resize_images',
		label: 'Resize images',
		hint: `Shrink images if either side exceeds ${resize_side_pixels} pixels or the base64 data is at least ${resize_base64_bytes / 1024 ** 2} MiB. Fine detail may be lost.`,
		kind: 'choice',
		options: on_off,
	},
] as const;

export const image_policy = (
	settings: Pick<Settings, (typeof image_fields)[number]['key']>,
): ImagePolicy => ({
	block: settings.block_images === 'on',
	resize: settings.resize_images === 'on',
});

const toggle = { kind: 'choice', options: on_off } as const;

export const image_display_fields = [
	{
		key: 'show_images',
		label: 'Show images',
		hint: 'Show images in the terminal. Turning this off keeps your choices below and does not change what the model receives.',
		...toggle,
	},
	{
		key: 'images_transcript',
		label: 'Transcript images',
		hint: 'Show images in messages and tool results.',
		...toggle,
	},
	{
		key: 'images_composer',
		label: 'Composer images',
		hint: 'Preview attached images before you send a message.',
		...toggle,
	},
	{
		key: 'images_files',
		label: 'File images',
		hint: 'Show images in @ previews and rendered Markdown files.',
		...toggle,
	},
	{
		key: 'images_extensions',
		label: 'Extension images',
		hint: 'Show images in extension views.',
		...toggle,
	},
	{
		key: 'remote_images',
		label: 'Remote images',
		hint: 'Fetch remote images when you click, automatically when shown, or never. Fetching contacts the image host.',
		kind: 'choice',
		options: [
			{ value: 'click', label: 'On click' },
			{ value: 'auto', label: 'Automatic' },
			{ value: 'off', label: 'Off' },
		],
	},
] as const;

export type ImageDisplaySettings = Pick<
	Settings,
	(typeof image_display_fields)[number]['key']
>;

export const show_images = (
	settings: ImageDisplaySettings,
	area: ImageArea,
) =>
	settings.show_images === 'on' &&
	settings[`images_${area}`] === 'on';

export function remote_images(
	settings: ImageDisplaySettings,
): 'click' | 'auto' | 'off' {
	const mode = settings.remote_images;

	return mode === 'auto' || mode === 'off' ? mode : 'click';
}

export const theme_field = (palettes = themes) =>
	({
		key: 'theme',
		label: 'Theme',
		hint: 'Colours and syntax styles.',
		kind: 'choice',
		options: palettes.map(({ name }) => ({
			value: name,
			label: name,
		})),
	}) as const;

const git_styles = [
	{ value: 'accent', label: 'Accent' },
	{ value: 'muted', label: 'Muted' },
	{ value: 'plain', label: 'Plain' },
] as const;

export const display_fields = [
	{
		key: 'git_status',
		label: 'Git status',
		kind: 'choice',
		hint: 'Branch and file counts on the composer border. Plain uses the normal text colour.',
		options: [...git_styles, { value: 'off', label: 'Off' }],
	},
	{
		key: 'git_diff',
		label: 'Git diff',
		kind: 'choice',
		hint: 'Tracked lines added and removed since HEAD, including staged changes. Colour uses the theme’s addition and deletion colours.',
		options: [
			{ value: 'off', label: 'Off' },
			{ value: 'colour', label: 'Colour' },
			...git_styles,
		],
	},
	{
		key: 'activity_display',
		label: 'Activity',
		kind: 'choice',
		hint: 'Show diffs, checks and diagnostics in full or open them individually. Commands, reads and skills stay visible.',
		options: [
			{ value: 'compact', label: 'Compact' },
			{ value: 'expanded', label: 'Expanded' },
		],
	},
	{
		key: 'scroll',
		label: 'Scroll',
		kind: 'choice',
		hint: 'Off hides the scrollbar. In Navigator, click a mark or use Alt+↑/↓ to jump between prompts. Alt+J returns.',
		options: [...on_off, { value: 'navigator', label: 'Navigator' }],
	},
	{
		key: 'badge_style',
		label: 'Status badges',
		kind: 'choice',
		hint: 'Choose how inline statuses look in replies. Quiet uses muted text and a symbol instead of a fill.',
		options: badge_styles,
	},
	{
		key: 'diff_lines',
		label: 'Inline diff',
		hint: 'Lines per diff, lines kept visible at the end of command output, and lines before a long prompt folds.',
		kind: 'choice',
		options: [
			{ value: '6', label: '6 lines' },
			{ value: '12', label: '12 lines' },
			{ value: '24', label: '24 lines' },
			{ value: '0', label: 'Full' },
		],
	},
	{
		key: 'panel_width',
		label: 'Panel width',
		hint: 'Width of File preview and Diff Review, whether pinned or floating. Narrow terminals use the full width.',
		kind: 'choice',
		options: [40, 45, 50, 55, 60].map((width) => ({
			value: String(width),
			label: width + '%',
		})),
	},
	{
		key: 'widget_width',
		label: 'Widget width',
		hint: 'Preferred width of the terminal column for pinned widgets and the live trace. It shrinks to leave room for chat.',
		kind: 'choice',
		options: widget_widths.map((width) => ({
			value: String(width),
			label: width + ' cols',
		})),
	},
	{
		key: 'reduce_motion',
		label: 'Reduce motion',
		kind: 'choice',
		hint: 'Skip animations without changing the splash or spinner settings.',
		options: [
			{ value: 'off', label: 'Off' },
			{ value: 'on', label: 'On' },
		],
	},
	{
		key: 'splash',
		label: 'Splash',
		hint: 'The svarness sign and start-up facts shown in an empty conversation. No animation shows them at once, already lit.',
		kind: 'choice',
		options: splash_choices,
	},
	{
		key: 'desktop_notifications',
		label: 'Desktop notifications',
		kind: 'choice',
		hint: 'Notify when a reply finishes or a question needs your input. Unfocused sends alerts only while the terminal lacks focus. Requires terminal support.',
		options: [
			{ value: 'unfocused', label: 'Unfocused' },
			{ value: 'always', label: 'Always' },
			{ value: 'off', label: 'Off' },
		],
	},
	{
		key: 'notification_detail',
		label: 'Show in notifications',
		kind: 'choice',
		hint: 'Status shows timing and file counts. Session adds project and session names. Preview also shows reply or question text, which may appear on your lock screen.',
		options: [
			{ value: 'status', label: 'Status' },
			{ value: 'session', label: 'Session' },
			{ value: 'preview', label: 'Preview' },
		],
	},
	{
		key: 'tab_title',
		label: 'Tab title',
		hint: 'Set the terminal tab title to the session name and project, with a spinner while working, ◉ while a question waits for you, and ○ when idle.',
		kind: 'choice',
		options: on_off,
	},
	{
		key: 'title_spinner',
		label: 'Title spinner',
		hint: 'The tab title spinner while the model works.',
		kind: 'choice',
		options: spinners.map((s) => ({
			value: s.value,
			label: s.label,
		})),
	},
	{
		key: 'spinner_speed',
		label: 'Spinner speed',
		hint: 'Time per spinner frame in the tab title.',
		kind: 'choice',
		options: spinner_speeds,
	},
] as const;
