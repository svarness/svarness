import { track_ended_agents } from '@svarness/app/agent/ended-agents.svelte';
import type { LiveLaunch } from '@svarness/app/args';
import { bind_dashboard } from '@svarness/app/dashboard';
import type { create_demo } from '@svarness/app/demo';
import {
	command_options,
	local_sources,
} from '@svarness/app/local-ports';
import { log_redactor } from '@svarness/app/observe';
import { open_session_stores } from '@svarness/app/open-stores';
import { history_recall } from '@svarness/app/recall';
import {
	capture_reload,
	reopen_session,
	type ReloadSession,
} from '@svarness/app/reload';
import {
	bind_session_services,
	type SessionStores,
} from '@svarness/app/session/services.svelte';
import { database_view } from '@svarness/app/settings/fields';
import { apply_launch_model } from '@svarness/app/settings/launch-model';
import { Settings } from '@svarness/app/settings/settings.svelte';
import { gated_context } from '@svarness/app/settings/turn-settings';
import {
	prune_at_startup,
	storage_services,
	type StorageServices,
} from '@svarness/app/storage';
import { create_usage_source } from '@svarness/app/widgets/usage-source.svelte';
import { error_text } from '@svarness/core';
import type { ContextStore } from '@svarness/domain';
import {
	create_command_ports,
	create_workspace_tools,
} from '@svarness/local';
import type { ModelAccess } from '@svarness/model';
import {
	database_location,
	open_databases,
	open_settings,
	type DatabasePair,
} from '@svarness/store';
import { render, type RenderOptions } from 'opentui-svelte';
import type { AppProps } from './app-props.ts';
import App from './app.svelte';
import {
	extension_ports,
	offline_extensions,
} from './extensions/index.ts';
import {
	bind_live_services,
	open_conversation,
	open_live_model,
} from './live-model.ts';
import Reloading from './reloading.svelte';
import { sync_terminal_background } from './terminal-background.svelte.ts';

type Mounted = Awaited<ReturnType<typeof render>>;

export type Cover = { unmount(): Promise<void> };

export async function draw_cover(
	renderer: Mounted['renderer'],
): Promise<Cover> {
	const drawn = await render(Reloading, { renderer });

	await Promise.race([
		new Promise<void>((painted) => {
			renderer.once('frame', () => painted());
			renderer.requestRender();
		}),
		new Promise<void>((later) => setTimeout(later, 250)),
	]);

	return { unmount: () => drawn.unmount() };
}

export const terminal_options = {
	useKittyKeyboard: { events: true },
	kittyImageTransport: 'zlib',
	exitOnCtrlC: false,
	// Keep OpenTUI's exit signals except SIGPIPE: a peer disconnecting
	// before we answer a socket request shouldn't close the terminal.
	exitSignals: [
		'SIGINT',
		'SIGTERM',
		'SIGQUIT',
		'SIGABRT',
		'SIGHUP',
		'SIGBREAK',
		'SIGBUS',
	],
} satisfies RenderOptions<AppProps>['renderer'];

export type OpenInput = {
	cwd: string;
	demo?: Awaited<ReturnType<typeof create_demo>>;
	live?: typeof import('@svarness/model');
	flags?: LiveLaunch;
	memory?: DatabasePair;
	renderer?: Mounted['renderer'];
	resume?: ReloadSession;
	cover?: Cover;
};

export type OpenApp = {
	renderer: Mounted['renderer'];
	session(): ReloadSession & { resumable: boolean };
	close(): Promise<void>;
};

const startup_message = (
	carried: boolean | undefined,
	access: ModelAccess | undefined,
) => ({
	restored: carried,
	text: access?.auth_error
		? `${access.auth_error} Environment API keys still work.`
		: '',
});

function open_state(
	dbs: DatabasePair,
	workspace: string,
	access: ModelAccess | undefined,
	{ live, flags, resume }: OpenInput,
	redact: ReturnType<typeof log_redactor>,
) {
	const settings = new Settings(
		open_settings(),
		workspace,
		access,
		flags?.model ? undefined : live?.env_selection(),
	);

	const stores = open_session_stores(
		dbs,
		() => !flags?.print && settings.auto_name === 'on',
		redact,
		{
			days: Number(settings.retention_days),
			events: Number(settings.retention_events),
		},
	);

	const keep = resume?.id ?? flags?.resume;
	prune_at_startup(
		dbs,
		workspace,
		stores,
		{
			session_days: Number(settings.session_days),
			undo_days: Number(settings.undo_days),
		},
		keep && keep !== true ? [{ workspace, id: keep }] : [],
	);

	return { settings, stores };
}

type Built = {
	input: OpenInput;
	workspace: string;
	tools: Awaited<ReturnType<typeof create_workspace_tools>>;
	settings: Settings;
	stores: SessionStores;
	redact: ReturnType<typeof log_redactor>;
	live: ReturnType<typeof open_live_model> | undefined;
	access: ModelAccess | undefined;
	storage: StorageServices;
	database: string;
};

function bind_services(
	{ stores, settings, workspace, tools }: Built,
	conversation: ReturnType<typeof open_conversation>,
) {
	const session_stores = {
		...stores,
		session_model: settings.session_model,
	};

	const session = bind_session_services(
		conversation,
		session_stores,
		workspace,
		tools,
	);

	const stop_dashboard = bind_dashboard(
		conversation,
		session.services,
		session_stores,
		async (readers) => {
			const { start_dashboard } =
				await import('@svarness/web/dashboard');

			return start_dashboard(
				{
					...readers,
					observability: {
						...readers.observability,
						async evals(range) {
							const { eval_reports } = await import('./eval.ts');

							return eval_reports(
								workspace,
								range,
								stores.observability,
							);
						},
					},
				},
				settings,
			);
		},
	);

	return { session, stop_dashboard };
}

function start_app(built: Built) {
	const { input, workspace, tools, settings, stores, live, access } =
		built;

	let sidecar: (() => ContextStore) | undefined;
	let current: (() => string) | undefined;
	let session_cost: (() => number) | undefined;
	const slots = live ? live.extensions : offline_extensions();
	const run_label = input.demo ? 'Offline demo' : 'Live';
	const sources = local_sources(input.cwd, tools);

	const conversation = open_conversation(
		live,
		{
			model: input.demo?.model ?? live!.model,
			redact: built.redact,
			writer: tools.writer,
			...create_command_ports(input.cwd, command_options(settings)),
			...settings.turn_options,
			context: gated_context(settings, () => sidecar?.()),
			sources,
			views: { run: tools.view_script },
			recall: history_recall(stores.history, workspace, () =>
				current?.(),
			),
			...(input.flags?.max_cost !== undefined && {
				max_cost: input.flags.max_cost,
				session_cost: () => session_cost?.() ?? 0,
			}),
			...extension_ports(slots),
		},
		{ stores, workspace, session: () => current?.() },
	);

	const { session, stop_dashboard } = bind_services(
		built,
		conversation,
	);

	const { services } = session;
	services.storage = built.storage;

	sidecar = session.context;
	current = () => services.current_session();
	session_cost = () => {
		const report = services.usage('session', 'totals');

		return report.totals.cost_usd + (report.active?.cost_usd ?? 0);
	};

	if (live) bind_live_services(session, live);

	track_ended_agents(
		services,
		stores.history,
		workspace,
		(id, name) => slots.user.found.saved_status(id, name),
	);
	sources.push(create_usage_source(conversation, services));

	const app = { database: built.database, services, conversation };
	const carried = reopen_session(input.resume, stores.history, app);

	const props = {
		conversation,
		services,
		settings,
		cwd: input.cwd,
		mode: run_label,
		models: access,
		launch:
			input.resume || input.flags?.print ? undefined : input.flags,
		extensions: slots,
		startup_notice: startup_message(carried, access),
		welcome: input.demo?.welcome,
		earlier_prompts: () =>
			stores.history.prompts(workspace, services.current_session()),
	} satisfies AppProps;

	services.extension_notices = () => slots.user.found.notices;

	return {
		props,
		session: () => ({
			...capture_reload(app),
			resumable:
				!!live &&
				built.database !== ':memory:' &&
				(!!conversation.messages.length ||
					!!services.session_name?.()),
		}),
		close() {
			try {
				stop_dashboard();
				session.dispose();
			} finally {
				conversation.dispose();
				slots.user.found.dispose();
			}
		},
	};
}

async function close_all(opened: (() => void | Promise<void>)[]) {
	const errors: string[] = [];

	for (const one of opened.splice(0).reverse()) {
		try {
			await one();
		} catch (error) {
			errors.push(error_text(error));
		}
	}

	if (errors.length) throw new Error(errors.join('\n'));
}

export async function open_runtime(input: OpenInput) {
	const { resume, flags, memory } = input;
	const opened: (() => void | Promise<void>)[] = [];
	const close = () => close_all(opened);

	try {
		const access =
			input.live && (await input.live.open_model_access());

		if (access) opened.push(() => access.close());

		const location = database_location();
		const dbs = memory ?? open_databases(location.path);
		const workspace = input.demo ? 'offline-demo' : input.cwd;

		if (!memory) opened.push(() => dbs.close());

		let live: Built['live'];

		const redact = log_redactor(
			input.live,
			access,
			() => live?.extensions.user.found.redactions ?? [],
		);

		const { settings, stores } = open_state(
			dbs,
			workspace,
			access,
			input,
			redact,
		);

		settings.use_database(database_view(location));

		const tools =
			input.demo?.tools ?? (await create_workspace_tools(input.cwd));

		live =
			input.live &&
			open_live_model(
				input.live,
				input.cwd,
				tools,
				settings,
				access!,
				input.flags,
			);

		if (live) opened.push(() => live.extensions.user.found.drain());

		const storage = memory
			? { ...location, path: ':memory:' }
			: location;

		const app = start_app({
			input,
			workspace,
			tools,
			settings,
			stores,
			redact,
			live,
			access,
			storage: storage_services(dbs, storage, stores),
			database: storage.path,
		});

		opened.push(() => app.close());

		if (!resume && flags && access) {
			if (flags.resume && flags.resume !== true)
				app.props.services.resume_session(flags.resume);
			apply_launch_model(settings, access, flags);
		}

		return { ...app, close };
	} catch (error) {
		await close();
		throw error;
	}
}

export async function open_app(input: OpenInput): Promise<OpenApp> {
	const opened: (() => void | Promise<void>)[] = [];
	const close = () => close_all(opened);

	try {
		const app = await open_runtime(input);
		opened.push(app.close);
		await input.cover?.unmount();

		const mounted = await render(App, {
			renderer: input.renderer ?? terminal_options,
			props: app.props,
		});

		opened.push(mounted.unmount);

		if (process.stdout.isTTY)
			opened.push(
				sync_terminal_background(
					mounted.renderer,
					app.props.settings,
				),
			);

		return {
			renderer: mounted.renderer,
			session: app.session,
			close,
		};
	} catch (error) {
		try {
			await close();
		} finally {
			if (input.renderer && !input.renderer.isDestroyed)
				input.renderer.destroy();
		}

		throw error;
	}
}
