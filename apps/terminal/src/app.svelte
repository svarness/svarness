<script lang="ts">
	import { ConversationNav } from '@svarness/app/agent/nav.svelte';
	import { completion_at } from '@svarness/app/commands/completion';
	import { ctrl_enter_key } from '@svarness/app/composer';
	import { Composer } from '@svarness/app/composer/controller.svelte';
	import {
		EscapeTap,
		key_action,
	} from '@svarness/app/composer/key-plan';
	import {
		PromptHistory,
		session_prompts,
	} from '@svarness/app/composer/prompt-history';
	import { extension_reply } from '@svarness/app/extensions/reply';
	import { header_label } from '@svarness/app/models/choices';
	import { QuitKey } from '@svarness/app/quit-key.svelte';
	import { Settings } from '@svarness/app/settings/settings.svelte';
	import {
		held_heading,
		status_text,
		tab_key,
	} from '@svarness/app/status';
	import { newest_in_reply } from '@svarness/app/widgets/pins';
	import type { ChatMessage } from '@svarness/domain';
	import { task_wakes } from '@svarness/domain';
	import {
		output_key,
		panel_theme,
		shortcuts,
	} from '@svarness/presentation';
	import MentionPicker from '@svarness/ui/mention-picker.svelte';
	import { getRenderer, onKeyPress, onPaste } from 'opentui-svelte';
	import {
		ScrollBoxRenderable,
		stripAnsiSequences,
		type TextareaRenderable,
	} from 'opentui-svelte/core';
	import { flushSync, onDestroy, onMount, untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import type { AppProps } from './app-props.ts';
	import { use_clipboard } from './clipboard.svelte.ts';
	import { TerminalCommands } from './commands/flow.svelte.ts';
	import Panels from './commands/panels.svelte';
	import ComposerBox from './composer/box.svelte';
	import CommandPicker from './composer/command-picker.svelte';
	import ComposerExtras from './composer/extras.svelte';
	import ModelPicker from './composer/model-picker.svelte';
	import ComposerPanes from './composer/panes.svelte';
	import { composer_tools } from './composer/tools.svelte.ts';
	import { use_notifications } from './desktop-notifications.ts';
	import {
		composer_gap,
		side_panel_width,
		use_dimensions,
	} from './dimensions.ts';
	import { provide_ui_contexts } from './directive-data.ts';
	import { use_composer } from './extensions/composer.ts';
	import { extension_panel } from './extensions/extension.ts';
	import { offline_extensions } from './extensions/index.ts';
	import { PanelQueue } from './extensions/panel-queue.svelte.ts';
	import { SideViews } from './extensions/side-view.svelte.ts';
	import { provide_editor_host } from './extensions/view/editors.ts';
	import Footer from './footer.svelte';
	import Header from './header.svelte';
	import Box from './primitives/box.svelte';
	import DockedView from './primitives/docked-view.svelte';
	import Navigator from './primitives/navigator.svelte';
	import PanelLayer from './primitives/panel-layer.svelte';
	import { ScrollWatch } from './scroll-watch.svelte.ts';
	import { sync_tab_title } from './tab-title.svelte.ts';
	import { review_action } from './transcript/diff-review.ts';
	import { TranscriptHistory } from './transcript/history.svelte.ts';
	import { use_links } from './transcript/links.ts';
	import { PromptNavigator } from './transcript/navigator.svelte.ts';
	import NoticeBox from './transcript/notice-box.svelte';
	import PreviewPanel from './transcript/preview-panel.svelte';
	import {
		FilePreview,
		type Preview,
	} from './transcript/preview.svelte.ts';
	import Transcript from './transcript/transcript.svelte';
	import Pins from './widgets/pins.svelte';

	let {
		conversation: chat,
		mode,
		services,
		settings = new Settings(),
		earlier_prompts,
		welcome,
		cwd = process.cwd(),
		now = Date.now,
		models,
		startup_notice,
		launch,
		extensions = offline_extensions(),
	}: AppProps = $props();

	const get_services = () => services;
	const get_chat = () => chat;

	provide_ui_contexts(() => ({ chat, services, settings }));

	let theme = $derived(settings.active_theme);
	let framed = $derived(panel_theme(theme));
	let input: TextareaRenderable;
	const get_input = () => input;
	const renderer = getRenderer();
	const scroll = new ScrollWatch();

	const commands: TerminalCommands = new TerminalCommands({
		chat: get_chat,
		services: get_services,
		settings: () => settings,
		models: () => models,
		input: get_input,
		composer: () => composer,
		field: () => field,
		scroll,
	});

	const { feedback, report, show, run } = commands;
	const panel = $derived(commands.panel);

	const queued = new PanelQueue(() => panel, show);

	const onclosed = queued.bind(
		untrack(() => chat),
		run,
	);

	const dimensions = use_dimensions();
	const padding = $derived(dimensions.width >= 64 ? 2 : 1);
	const side = new SideViews();

	const preview_width = $derived(
		side_panel_width(dimensions.width, Number(settings.panel_width)),
	);

	function preview_signal(cancel?: AbortSignal) {
		const session = services?.session_signal?.();

		return AbortSignal.any([
			extensions.user.found.signal,
			...(session ? [session] : []),
			...(cancel ? [cancel] : []),
		]);
	}

	function review(preview: Preview, signal?: AbortSignal) {
		side.show({ preview }, preview_signal(signal));
	}

	function overlay(spec: Preview, signal: AbortSignal) {
		queued.open(
			extension_panel(PreviewPanel, {
				spec,
				signal,
				get panel_width() {
					return preview_width;
				},
				toggle: () => side.show({ preview: spec }, signal, false),
			}),
		);
	}

	const links = use_links(
		get_services,
		(href, app) =>
			overlay(new FilePreview(href, app), preview_signal()),
		report,
	);

	const nav = new ConversationNav(() => {
		composer.switch_recipient();
		scroll.bottom();
	});

	const saved_conversations = () => services?.ended_agents?.() ?? [];

	let idle = $derived(chat.phase === 'idle');
	let ready = $derived(!feedback.busy && idle);
	let shown = $derived(nav.conversation ?? chat);

	// Resuming another session can replace the transcript on the same Conversation.
	const first = $derived(shown.display_messages[0]);

	const history = $derived(
		first ? new TranscriptHistory(shown) : undefined,
	);

	const navigator = $derived(
		settings.scroll === 'navigator' && first
			? new PromptNavigator(shown, history)
			: undefined,
	);

	const reply_actions = (message: ChatMessage) => {
		const { user } = extensions;

		if (
			!user.found.has_reply_actions &&
			!message.changes?.length &&
			!message.text.includes('```')
		)
			return [];
		const reply = extension_reply(message, shown.redact);

		if (!reply) return [];

		const actions = user.found.reply_actions(reply, (source) =>
			user.context(undefined, source),
		);

		const action = review_action(reply, review);

		return action ? [action, ...actions] : actions;
	};

	const clipboard = use_clipboard(get_services, () => ({
		panel: panel ?? side.focused,
		shown,
		input,
	}));

	const blocked = () => !!panel || side.focused;

	const field = use_composer(
		() => input,
		blocked,
		() => !!nav.viewed,
		untrack(() => extensions),
		{
			theme: () => theme,
			report,
			copy_text: clipboard.copy_text,
			open_panel: queued.open,
			side_view: side.open,
			review,
			view_conversation: (view, signal) => nav.show(view, signal),
			saved_conversations,
			parent_conversation: () => services?.agent_parent?.(),
			resume_conversation: (id) => {
				if (!services) throw new Error('Conversation unavailable.');
				services.resume_session(id);
				nav.show();
			},
		},
	);

	const { mounted } = field;

	provide_editor_host({
		mounted,
		get cwd() {
			return cwd;
		},
		get files() {
			return services;
		},
	});

	const heading = held_heading();

	let status = $derived(
		mounted.title ||
			nav.viewed?.child.status ||
			status_text(chat, feedback.busy, undefined, heading),
	);

	use_notifications(() => ({
		chat,
		settings,
		services,
		questions: extensions.questions,
	}));

	sync_tab_title(() => ({
		chat,
		settings,
		services,
		mounted,
		busy: feedback.busy,
		view: panel instanceof Object ? panel.view : undefined,
	}));

	const pinned = $derived(chat.pinned);

	let trace_pinned = $state(false);
	const has_pins = $derived(trace_pinned || pinned.length > 0);

	function unpin(id: number) {
		chat.unwatch(id);
		input?.focus();
	}

	let folds_open = $state<boolean>();

	const prompt_list = () =>
		session_prompts(
			shown.display_messages,
			nav.viewed ? undefined : earlier_prompts,
		);

	const completed = new SvelteSet<string>();

	const active_tasks = $derived(
		chat.tasks.items.filter((task) => task.status === 'running')
			.length,
	);

	const composer = new Composer({
		...field.editor,
		chat: get_chat,
		nav,
		user_sent: () => {
			completed.clear();
			extensions.user.found.user_sent();
		},
		feedback,
		prompts: new PromptHistory(prompt_list),
		cwd: () => cwd,
		panel: blocked,
		complete_args: (text) =>
			completion_at(text, chat.sources, {
				models,
				registry: extensions.user.found,
				saved_conversations,
			}),
		files: () => !!services,
		library: () => services?.library,
		mentions: () => extensions.user.found.mentions,
		run,
		scroll_bottom: () => scroll.bottom(),
	});

	const tools = composer_tools({
		composer,
		feedback,
		input: get_input,
		services: get_services,
		shown: () => shown,
		prompts: prompt_list,
		open: queued.open,
		copy: async (text) => {
			await clipboard.copy_text(text);
		},
	});

	const preview = $derived(
		tools.preview && !composer.completions.visible,
	);

	const expanded = $derived(
		!composer.completions.visible && tools.expanded,
	);

	const destination = $derived(
		composer.address?.target.name ??
			nav.viewed?.child.name ??
			composer.shell?.title ??
			(composer.draft.trimStart().startsWith('/')
				? 'Command'
				: services?.session_name?.() || 'Main chat'),
	);

	onMount(() => {
		if (launch) void commands.start(launch, extensions);

		return chat.tasks.on_complete((task) => {
			// A wake already delivers a visible message in this conversation.
			if (!task_wakes(task)) completed.add(task.id);
		});
	});

	const escape_tap = new EscapeTap();
	const quit = new QuitKey();

	onDestroy(() => quit.dispose());

	function press_quit() {
		if (quit.press()) renderer.destroy();
	}

	function restore_composer_focus() {
		if (
			!blocked() &&
			renderer.currentFocusedRenderable instanceof ScrollBoxRenderable
		)
			input.focus();
	}

	onPaste((event) => {
		if (!event.defaultPrevented) restore_composer_focus();
	});

	onKeyPress((key) => {
		if (key.defaultPrevented) return;

		if (
			!panel &&
			side.current &&
			key.meta &&
			!key.ctrl &&
			!key.shift &&
			key.name === 's'
		) {
			key.preventDefault();
			flushSync(() => (side.focused = !side.focused));

			return;
		}

		const action = key_action(key, {
			panel: blocked(),
			picker: composer.completions.visible,
			taken: (k) =>
				field.key(k) ||
				tools.key(k) ||
				(!composer.completions.visible && nav.key(k, composer.draft)),
			tab: () => tab_key(shown, input),
			ctrl_enter: ctrl_enter_key(key),
			remove_chip: () => composer.remove_chip(),
			recall: (d) => composer.recall(d),
			scrolled: (k) =>
				navigator?.key(k) ||
				scroll.key(k) ||
				output_key(k, shown.display_messages),
			ready,
			idle,
			draft: composer.draft,
			pins: has_pins,
		});

		if (action === 'pass') {
			if (
				!key.ctrl &&
				!key.meta &&
				!key.super &&
				!key.hyper &&
				(key.name === 'space' || /^[^\p{Cc}]+$/u.test(key.sequence))
			)
				restore_composer_focus();

			return;
		}

		if (action === 'quit') {
			if (blocked()) {
				// Panel listeners run after the app and may consume Ctrl+C.
				queueMicrotask(() => {
					if (!key.defaultPrevented && !renderer.isDestroyed)
						press_quit();
				});

				return;
			}

			if (input.plainText) input.clear();
			press_quit();
		} else if (action === 'theme') show('theme');
		else if (action === 'settings') show('settings');
		else if (action === 'ctrl_enter') void composer.submit(true);
		else if (action === 'undo') void run('/undo', '');
		else if (action === 'thinking') folds_open = !folds_open;
		else if (action === 'pin')
			chat.pin(newest_in_reply(chat.widgets));
		else if (action === 'unpin' && trace_pinned) trace_pinned = false;
		else if (action === 'unpin') unpin(pinned[pinned.length - 1].id);
		else if (action === 'stop') chat.stop();
		else if (action === 'escape') {
			input.focus();

			if (escape_tap.twice(now(), ready && !composer.draft))
				void run('/rewind', '');
		}

		key.preventDefault();
	});
</script>

{#snippet side_view()}
	{#if side.current}
		{#key side.current}
			{const item = side.current}
			{const active = $derived(!panel && side.focused)}
			{const activate = () => {
				if (side.current === item) side.focused = true;
			}}
			{#if 'preview' in item}
				<PreviewPanel
					spec={item.preview}
					signal={item.signal}
					onclose={item.close}
					panel_width={Math.min(
						preview_width,
						dimensions.width - 2 * padding,
					)}
					toggle={() => overlay(item.preview, item.signal)}
					{active}
					{activate}
					theme={framed}
				/>
			{:else}
				<DockedView
					{item}
					{active}
					{activate}
					open_panel={queued.open}
					theme={framed}
				/>
			{/if}
		{/key}
	{/if}
{/snippet}

<box
	height="100%"
	backgroundColor={theme.background}
	onMouseDown={clipboard.paste}
>
	<Box width="100%" height="100%" paddingX={padding}>
		<Header {theme} label={header_label(models, settings, mode)} />
		<Pins
			side={side.current ? side_view : undefined}
			panel_width={
				side.current && 'preview' in side.current
					? preview_width
					: undefined
			}
			widgets={pinned}
			preferred={Number(settings.widget_width)}
			{theme}
			{services}
			bind:trace={trace_pinned}
			onopen={() => show('trace')}
			onclose={unpin}
		>
			<Box
				flexGrow={1}
				flexBasis={0}
				minHeight={1}
				flexDirection="row"
			>
				<scrollbox
					onMouse={links}
					flexGrow={1}
					flexBasis={0}
					minHeight={1}
					scrollX={false}
					stickyScroll
					stickyStart="bottom"
					{@attach (el) =>
						scroll.attach(
							el.renderable,
							theme,
							settings.scroll,
							navigator,
							history,
						)
					}
				>
					<Transcript
						chat={shown}
						start={history?.start ?? 0}
						{theme}
						{welcome}
						{folds_open}
						{settings}
						{reply_actions}
					/>
					<NoticeBox
						notice={feedback.notice}
						completed={
							nav.viewed
								? undefined
								: chat.tasks.items.filter((task) =>
										completed.has(task.id),
									)
						}
						{startup_notice}
						{theme}
						notices={
							nav.viewed ? undefined : services?.extension_notices?.()
						}
						error={shown.error}
					/>
				</scrollbox>
				{#if navigator}
					<Navigator {navigator} {theme} />
				{/if}
			</Box>
		</Pins>
		<box
			flexShrink={0}
			marginTop={composer_gap(dimensions.height)}
			onMouseDown={() => (side.focused = false)}
		>
			{const args = $derived(composer.completions.args)}
			{#if args?.models}
				<ModelPicker
					models={args.models}
					query={args.query}
					current={settings.session_model.effective()}
					theme={framed}
					onchoose={(option) =>
						run('/model ' + option.id, composer.draft)
					}
					oncomplete={composer.complete_command}
					onclose={composer.dismiss_picker}
				/>
			{:else if composer.completions.commands || args}
				<CommandPicker
					title={args?.title ?? 'Commands'}
					options={args?.options ?? commands.listed}
					query={args ? '' : composer.draft}
					theme={framed}
					onchoose={
						args ? composer.complete_command : commands.choose
					}
					oncomplete={composer.complete_command}
					onclose={composer.dismiss_picker}
				/>
			{:else if composer.completions.snippet}
				<CommandPicker
					title="Snippets"
					options={composer.completions.snippet.options}
					query={composer.completions.snippet.query}
					empty={composer.completions.snippet.empty}
					theme={framed}
					onchoose={composer.complete_snippet}
					oncomplete={composer.complete_snippet}
					onclose={composer.dismiss_picker}
				/>
			{:else if composer.completions.mention && services}
				<MentionPicker
					mention={composer.completions.mention}
					source={services}
					messages={shown.messages}
					{dimensions}
					theme={framed}
					onchoose={composer.choose_file}
					onaddress={composer.choose_target}
					provider={composer.mentions}
					onclose={composer.dismiss_picker}
				/>
			{/if}
			<ComposerExtras
				{theme}
				draft={
					composer.completions.visible ? '' : composer.expanded_body
				}
				address={composer.address?.target}
				error={services?.save_error?.() ?? feedback.error}
				chips={composer.chips}
				chat={nav.viewed ? undefined : chat}
				onedit={(id) => composer.edit_queued(id)}
				onremove={(id) => {
					chat.queue.take(id);
					input?.focus();
				}}
			/>
			<ComposerPanes
				{theme}
				{preview}
				{expanded}
				{destination}
				text={composer.expanded_body}
				images={composer.chips.length}
			>
				{#snippet children(tall, width)}
					<ComposerBox
						{width}
						behind={scroll.behind}
						expanded={tall}
						{services}
						{settings}
						{status}
						mention_title={
							nav.viewed
								? undefined
								: extensions.user.found.mention_title
						}
						view={nav.viewed}
						focused={!blocked()}
						active={ready}
						shell={composer.shell}
						placeholder={composer.hint(idle, shown.suggestion)}
						onchange={() => composer.sync()}
						onready={(el) => (input = el)}
						onsubmit={() => composer.submit()}
						onpaste={(e) =>
							composer.paste(
								e,
								stripAnsiSequences(new TextDecoder().decode(e.bytes)),
							)
						}
					/>
				{/snippet}
			</ComposerPanes>
		</box>
		<Footer
			{theme}
			item={
				!panel && !nav.viewed
					? extensions.user.found.footer
					: undefined
			}
			messages={shown.messages}
			tasks={
				!panel &&
				!nav.viewed &&
				(active_tasks || chat.tasks.foreground.length)
					? {
							label: active_tasks
								? '/tasks ' + active_tasks
								: '/tasks',
							open: () => show('tasks'),
						}
					: undefined
			}
			notice={quit.hint || clipboard.notice}
			hint={
				preview
					? shortcuts(
							['Alt+P', 'close preview'],
							['Enter', 'send'],
							['Shift+Enter', 'newline'],
						)
					: expanded
						? shortcuts(
								['Alt+M', 'shrink'],
								['Alt+P', 'preview'],
								['^G', 'compose'],
							)
						: composer.has_pastes
							? shortcuts(
									['^G', 'expand pasted text'],
									['Alt+P', 'preview'],
								)
							: (nav.viewed?.hint ?? composer.keys(idle, has_pins))
			}
		/>
	</Box>
	{#if panel}
		<PanelLayer {onclosed}>
			<Panels
				{commands}
				{chat}
				{models}
				{services}
				{settings}
				theme={framed}
				bind:trace_pinned
			/>
		</PanelLayer>
	{/if}
</box>
