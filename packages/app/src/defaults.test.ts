import { expect, test } from 'vite-plus/test';
import {
	codex_windows,
	window_key,
} from './settings/context-window.ts';
import { fields, Settings } from './settings/settings.svelte.ts';

function current_defaults() {
	const settings = new Settings();

	return Object.fromEntries([
		...fields.map((field) => [field.key, settings.get(field.key)]),
		...Array.from(codex_windows, ([id, tokens]) => [
			window_key(id),
			String(tokens),
		]),
	]);
}

test('default settings stay at their expected starting values', () => {
	expect(current_defaults()).toEqual({
		theme: 'Midnight',
		project_trust: 'ask',
		context_window: '',
		compaction: 'pi',
		compaction_keep: 'pi',
		prompt_cache: 'short',
		speed: 'standard',
		request_timeout: 'pi',
		request_retries: 'pi',
		max_reply: 'pi',
		http_proxy: '',
		context_sidecar: 'on',
		project_context: 'on',
		suggest: 'off',
		auto_name: 'on',
		show_images: 'on',
		images_transcript: 'on',
		images_composer: 'on',
		images_files: 'on',
		images_extensions: 'on',
		remote_images: 'click',
		git_status: 'accent',
		git_diff: 'off',
		activity_display: 'compact',
		scroll: 'on',
		badge_style: 'solid',
		diff_lines: '12',
		panel_width: '55',
		widget_width: '60',
		reduce_motion: 'off',
		splash: 'on',
		desktop_notifications: 'unfocused',
		notification_detail: 'status',
		tab_title: 'on',
		title_spinner: 'quarters',
		spinner_speed: '1000',
		provider: '',
		model: '',
		thinking: 'off',
		classifier: '',
		block_images: 'off',
		resize_images: 'off',
		shell_env: '',
		steering_mode: 'all',
		follow_up_mode: 'one-at-a-time',
		retention_days: '14',
		retention_events: '100000',
		database_path: '',
		session_days: '0',
		undo_days: '0',
		'context_window:openai-codex/gpt-6.3-astra': '872000',
	});
});
