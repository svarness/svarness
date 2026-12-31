<script lang="ts">
	import type { Settings } from '@svarness/app/settings/settings.svelte';
	import type { Theme } from '@svarness/presentation';
	import { untrack } from 'svelte';
	import type { AppProps } from '../app-props.ts';
	import CommandPicker from '../composer/command-picker.svelte';
	import LoginPanel from '../login-panel.svelte';
	import RewindPanel from '../rewind-panel.svelte';
	import SettingsPanel from '../settings/panel.svelte';
	import ThemeSelector from '../theme-selector.svelte';
	import TracePanel from '../trace/panel.svelte';
	import type { TerminalCommands } from './flow.svelte.ts';
	import Tasks from './tasks.svelte';

	let {
		commands,
		chat,
		services,
		models,
		settings,
		theme,
		trace_pinned = $bindable(),
	}: {
		commands: TerminalCommands;
		chat: AppProps['conversation'];
		services: AppProps['services'];
		models: AppProps['models'];
		settings: Settings;
		theme: Theme;
		trace_pinned: boolean;
	} = $props();

	const { panel, pick, history, feedback, close } =
		$derived(commands);
</script>

{#if panel === 'login' && models}
	<LoginPanel
		{models}
		{theme}
		open_url={services?.open_url}
		onlogin={commands.logged_in}
		onclose={close}
	/>
{:else if typeof panel === 'object'}
	{#key panel}
		<!-- A pin action closes the overlay before the event finishes bubbling. -->
		{const current = untrack(() => panel)}
		<current.component {...current.props} {theme} onclose={close} />
	{/key}
{:else if panel === 'pick' && pick.list}
	<CommandPicker
		title={pick.list.title}
		options={pick.list.options}
		{theme}
		onchoose={(option) => pick.choose(option)}
		onclose={() => pick.close()}
	/>
{:else if panel === 'settings'}
	<SettingsPanel
		{settings}
		{theme}
		initial={pick.settings_focus}
		onpick={(key) => pick.from_settings(key)}
		onclose={() => pick.close_settings()}
	/>
{:else if panel === 'tasks'}
	<Tasks tasks={chat.tasks} {theme} onclose={close} />
{:else if panel === 'trace'}
	<TracePanel
		bind:pinned={trace_pinned}
		{services}
		{theme}
		phase={chat.phase}
		onclose={close}
	/>
{:else if panel === 'rewind'}
	<RewindPanel
		turns={chat.turns}
		{theme}
		onchoose={commands.rewind}
		onclose={() => close()}
	/>
{:else if panel === 'theme'}
	<ThemeSelector
		palettes={settings.palettes}
		{theme}
		onpreview={(name) => (settings.preview_theme = name)}
		onpick={(name) =>
			feedback.attempt(() => settings.set('theme', name))
		}
		onclose={close}
	/>
{:else if panel === 'history'}
	<CommandPicker
		title="Workspace history"
		options={history.sessions}
		onfilter={(query) => history.search(query)}
		placeholder="Search titles and messages…"
		{theme}
		onchoose={(option) => history.open(option)}
		onclose={close}
	/>
{:else if panel === 'help'}
	<CommandPicker
		title="Commands"
		options={commands.listed}
		{theme}
		onchoose={commands.choose}
		onclose={() => close()}
	/>
{/if}
