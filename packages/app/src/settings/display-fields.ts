import {
	badge_styles,
	spinner_speeds,
	spinners,
	splash_choices,
	themes,
} from '@svarness/presentation';
import { widget_widths } from '../widgets/pins.ts';
import { on_off } from './options.ts';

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
