import type {
	ExtensionContext,
	HarnessApi,
	WorkspaceManager,
} from 'svarness';
import { clean_sandboxes } from './clean.ts';
import { sandbox_command, sandbox_command_info } from './commands.ts';
import type { GitHelpers } from './git.ts';
import { sandbox_job_tools } from './jobs/tools.ts';
import { image_report } from './probe/report.ts';
import { builtin_providers } from './providers/index.ts';
import { registered_providers } from './providers/registered.ts';
import { SandboxKeyStore } from './setup/keys.ts';
import {
	register_preferences,
	type PreferenceApi,
} from './setup/preferences.ts';
import { SandboxSetup } from './setup/session.ts';
import { parse_sandbox_settings } from './setup/settings.ts';

export type Ready = (context: {
	signal: AbortSignal;
	ui: Pick<ExtensionContext['ui'], 'panel' | 'notify'>;
}) => Promise<void>;

type SandboxApi = Pick<
	HarnessApi,
	| 'cwd'
	| 'config_dir'
	| 'interactive'
	| 'secrets'
	| 'notify'
	| 'provided'
	| 'register_usage_detail'
	| 'register_command'
	| 'register_tools'
> &
	PreferenceApi & {
		helpers: GitHelpers &
			Pick<
				HarnessApi['helpers'],
				'fetch_no_idle_timeout' | 'workspace'
			>;
		on(event: 'ready', handler: Ready): void;
		on(
			event: 'session_start',
			handler: (event: { id: string }) => void,
		): void;
		on(event: 'session_end', handler: () => void): void;
		provide(key: 'workspace', manager: WorkspaceManager): void;
	};

function report(manager: SandboxSetup) {
	const keys = manager.keys();
	const saved = manager
		.keyed_entries()
		.filter((entry) => Boolean(keys[entry.id]))
		.map((entry) => entry.id);
	const job_secrets = manager.job_secret_names();

	return [
		...(manager.probes.running ? ['Probing now…'] : []),
		...image_report(
			manager.settings()?.images ?? {},
			manager.probes.results,
		),
		saved.length
			? `Provider keys saved: ${saved.join(', ')} (manage with /sandbox key)`
			: 'No provider keys saved (add with /sandbox key)',
		...(job_secrets.length
			? [
					`Job secrets saved: ${job_secrets.join(', ')} (manage with /sandbox secret)`,
				]
			: []),
	];
}

export function usage_detail(ms: number | undefined) {
	if (ms === undefined) return;
	const tenths = Math.round(ms / 100);

	if (tenths < 600) return `sandbox ${(tenths / 10).toFixed(1)}s`;
	const seconds = Math.floor(tenths / 10);
	const minutes = Math.floor(seconds / 60);
	const hours = Math.floor(minutes / 60);

	return `sandbox ${hours ? `${hours}h ` : ''}${minutes % 60}m ${seconds % 60}s`;
}

function provide_workspaces(
	api: SandboxApi,
	setup: SandboxSetup,
	user_files: () => boolean,
) {
	const places = setup.places();
	api.provide('workspace', {
		providers: places.providers,
		text: places.text,
		async open(provider, name, files) {
			const opened = await places.open(
				provider,
				name,
				user_files() ? files : undefined,
			);

			try {
				return {
					branch: opened.branch,
					intro: opened.intro,
					notes: opened.notes,
					close: opened.close,
					ports: api.helpers.workspace(opened.adapter),
				};
			} catch (error) {
				await opened.close();
				throw error;
			}
		},
	});
	api.register_usage_detail((name) =>
		usage_detail(setup.time_of(name)),
	);
}

export default async function sandbox_registration(api: SandboxApi) {
	let session: string | undefined;
	api.on('session_start', ({ id }) => {
		session = id;
	});
	api.on('session_end', () => {
		session = undefined;
	});

	const builtins = builtin_providers((url, init) =>
		api.helpers.fetch_no_idle_timeout(url, init),
	);

	const setup = new SandboxSetup({
		cwd: api.cwd,
		store: new SandboxKeyStore(api.secrets),
		config_dir: api.config_dir,
		helpers: api.helpers,
		builtins,
		session: () => session,
		sandbox: () => parse_sandbox_settings(preferences.settings()),
		changed: () => {
			api.invalidate();
			preferences.changed();
		},
	});

	setup.registered_providers = registered_providers(
		() => api.provided('sandbox.provider'),
		builtins,
		(text) => api.notify(text),
	);
	await setup.load_keys();

	const preferences = register_preferences(
		api,
		() => report(setup),
		() => setup.probes.soon(),
	);

	provide_workspaces(api, setup, preferences.user_files);
	api.register_tools(sandbox_job_tools(setup));
	api.register_command({
		...sandbox_command_info,
		run: (args, { ui, signal }) =>
			sandbox_command(args, setup, ui.panel.bind(ui), signal),
	});

	api.on('ready', async ({ ui, signal }) => {
		// Ready precedes session_start. Include providers published since setup.
		await setup.load_keys();

		if (signal.aborted) return;

		if (preferences.settings().probe !== 'off') setup.probes.soon();
		const current = session;

		if (!current || !api.interactive || !preferences.prompt()) return;

		const found = await setup
			.left_over(current)
			.catch(() => undefined);

		if (
			!found?.sandboxes.length ||
			signal.aborted ||
			session !== current
		)
			return;

		const result = await clean_sandboxes(
			setup,
			ui.panel.bind(ui),
			signal,
			{
				session: current,
				found,
			},
		);

		if (result && !signal.aborted && session === current)
			ui.notify(result);
	});
}
