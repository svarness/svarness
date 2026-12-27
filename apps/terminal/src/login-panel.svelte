<script lang="ts">
	import { type Choice } from '@svarness/app/commands/commands';
	import { provider_options } from '@svarness/app/models/choices';
	import type { ModelServices } from '@svarness/app/services';
	import { error_text } from '@svarness/core';
	import type {
		AuthEvent,
		AuthInteraction,
		AuthPrompt,
		AuthType,
	} from '@svarness/model';
	import { redact } from '@svarness/model/secrets';
	import { shortcuts, type Theme } from '@svarness/presentation';
	import { get_primitives } from '@svarness/ui';
	import PickerFrame from '@svarness/ui/picker-frame.svelte';
	import { onKeyPress } from 'opentui-svelte';
	import { onMount } from 'svelte';
	import CommandPicker from './composer/command-picker.svelte';

	let {
		models,
		theme,
		open_url,
		onlogin,
		onclose,
	}: {
		models: ModelServices;
		theme: Theme;
		open_url?: (url: string) => Promise<boolean>;
		onlogin: (message: string) => void;
		onclose: (message?: string, error?: boolean) => void;
	} = $props();

	type Pending = {
		prompt: AuthPrompt;
		resolve: (value: string) => void;
		reject: (reason: unknown) => void;
	};

	let stage = $state<'provider' | 'method' | 'running'>('provider');
	let providers = $state.raw<Choice[]>([]);
	let provider = $state('');
	let pending = $state.raw<Pending>();
	let lines = $state.raw<string[]>([]);
	let entry = $state('');
	const { Input, Text, Box } = get_primitives();

	const secrets = new Set<string>();
	const controller = new AbortController();

	onMount(() => {
		provider_options(models, 'all').then(
			(options) => (providers = options),
			(error) => onclose(String(error), true),
		);
	});

	let methods = $derived(
		models.providers('all').find((p) => p.id === provider)?.methods ??
			[],
	);

	let name = $derived(models.provider_name(provider));

	function describe(event: AuthEvent): string {
		switch (event.type) {
			case 'info':
				return [
					event.message,
					...(event.links ?? []).map((l) => l.url),
				]
					.filter(Boolean)
					.join('\n');
			case 'auth_url':
				void open_url?.(event.url);

				return [
					'Open this link to sign in:',
					event.url,
					event.instructions ?? '',
				]
					.filter(Boolean)
					.join('\n');
			case 'device_code':
				return `Enter code ${event.userCode} at ${event.verificationUri}`;
			case 'progress':
				return event.message;
		}
	}

	const interaction: AuthInteraction = {
		signal: controller.signal,
		prompt(prompt) {
			return new Promise((resolve, reject) => {
				entry = '';
				pending = { prompt, resolve, reject };
				prompt.signal?.addEventListener('abort', () => {
					if (pending?.prompt === prompt) pending = undefined;
					reject(prompt.signal?.reason);
				});
			});
		},
		notify(event) {
			lines = [...lines, describe(event)];
		},
	};

	async function run(type: AuthType) {
		stage = 'running';

		try {
			await models.login(provider, type, interaction);

			if (controller.signal.aborted) return;

			const next = models.models(provider).length
				? '/model picks a model.'
				: 'Choose a classifier in F2 → Model.';

			onlogin(
				`${type === 'oauth' ? 'Signed in to' : 'Saved the API key for'} ${name}. Stored in ${models.auth_path}. ${next}`,
			);
		} catch (error) {
			if (controller.signal.aborted) return;

			onclose(
				`${name} sign-in failed: ${redact(error_text(error), secrets)}`,
				true,
			);
		}
	}

	function choose_provider(option: Choice) {
		provider = option.id;

		if (methods.length === 1) void run(methods[0].type);
		else if (methods.length) stage = 'method';
		else
			onclose(
				`${option.label} takes its credentials from the environment only.`,
				true,
			);
	}

	function answer(text: string) {
		const current = pending;

		if (!current) return;

		if (current.prompt.type === 'secret' && text) secrets.add(text);
		pending = undefined;
		entry = '';
		current.resolve(text);
	}

	function cancel() {
		controller.abort(new Error('Cancelled'));
		pending?.reject(new Error('Cancelled'));
		pending = undefined;
		onclose('Sign-in cancelled.');
	}

	const secret = $derived(pending?.prompt.type === 'secret');

	onKeyPress((key) => {
		if (
			key.name !== 'escape' ||
			stage !== 'running' ||
			pending?.prompt.type === 'select'
		)
			return;
		cancel();
		key.preventDefault();
	});
</script>

{#if stage === 'provider'}
	<CommandPicker
		title="Log in: choose a provider"
		options={providers}
		empty={providers.length ? 'No matches' : 'Loading…'}
		{theme}
		onchoose={choose_provider}
		onclose={() => onclose()}
	/>
{:else if stage === 'method'}
	<CommandPicker
		title={`Log in › ${name}`}
		options={methods.map((m) => ({
			id: m.type,
			label: m.label,
			description: m.type === 'oauth' ? 'Sign in' : 'Paste a key',
		}))}
		{theme}
		onchoose={(option) => void run(option.id as AuthType)}
		onclose={() => onclose()}
	/>
{:else if pending?.prompt.type === 'select'}
	<CommandPicker
		title={pending.prompt.message}
		options={pending.prompt.options.map((o) => ({
			id: o.id,
			label: o.label,
			description: o.description ?? '',
		}))}
		{theme}
		onchoose={(option) => answer(option.id)}
		onclose={cancel}
	/>
{:else}
	<PickerFrame
		title={`Log in › ${name}`}
		{theme}
		footer={shortcuts(!!pending && ['Enter', 'submit'], [
			'Esc',
			'cancel',
		])}
	>
		{#each lines as line, i (i)}
			<Text pre wrap fg={theme.text} content={line} />
		{/each}
		{#if pending}
			<Box marginTop={1}>
				<Text
					pre
					wrap
					fg={theme.text}
					content={pending.prompt.message}
				/>
				<Input
					focused
					masked={secret}
					value={entry}
					placeholder={
						pending.prompt.placeholder ??
						(secret ? 'paste or type' : '')
					}
					fg={theme.text}
					bg={secret ? theme.surface : theme.background}
					placeholder_color={theme.muted}
					cursor_color={theme.accent}
					oninput={(value) => (entry = value)}
					onsubmit={() => answer(entry.trim())}
				/>
			</Box>
		{:else}
			<Text fg={theme.muted} content="Waiting…" />
		{/if}
	</PickerFrame>
{/if}
