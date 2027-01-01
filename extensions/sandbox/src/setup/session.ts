import { join } from 'node:path';
import type { WorkspaceUserFiles } from 'svarness';
import {
	open_sandbox_workspace,
	recover_sandbox,
	type Recovered,
} from '../agent-workspace.ts';
import type {
	ExtensionSandboxProvider,
	ProviderEntry,
	SandboxProvider,
} from '../contracts.ts';
import { error_text } from '../files.ts';
import type { GitHelpers } from '../git.ts';
import { jobs_store_path, load_jobs } from '../jobs/store.ts';
import { Probes } from '../probe/probes.ts';
import { sandbox_probes_path } from '../probe/results.ts';
import type { ProbeRun } from '../probe/run.ts';
import { sandbox_providers } from '../providers/index.ts';
import { sandbox_text } from './describe.ts';
import {
	job_secrets_index_path,
	type SandboxKeyStore,
} from './keys.ts';
import { SandboxLimits } from './managed.ts';
import { claim_owner, other_owner } from './owners.ts';
import {
	build_providers,
	cleanup_providers,
	sandbox_plan,
	type BuiltProvider,
	type SandboxPlan,
	type SkippedProvider,
} from './plan.ts';
import type { SandboxSettings } from './settings.ts';
import {
	left_over,
	sandbox_name,
	workspace_id,
	type LeftOver,
	type LeftSandbox,
} from './workspace.ts';

type Removed = {
	deleted: number;
	branches: string[];
	kept: { sandbox: LeftSandbox; error: string }[];
};

export class SandboxSetup {
	readonly #store: SandboxKeyStore;
	readonly #changed?: () => void;
	readonly #live = new Set<string>();
	readonly #builtins: readonly ProviderEntry[];
	readonly folder: string;
	readonly owners: string;
	readonly config_dir: string;
	readonly cwd: string;
	readonly helpers: GitHelpers;
	readonly session: () => string | undefined;
	readonly #settings?: () => SandboxSettings | undefined;
	registered_providers: () => readonly ExtensionSandboxProvider[] =
		() => [];

	constructor(live: {
		session?: () => string | undefined;
		sandbox?: () => SandboxSettings | undefined;
		store: SandboxKeyStore;
		config_dir: string;
		helpers: GitHelpers;
		builtins?: readonly ProviderEntry[];
		changed?: () => void;
		cwd: string;
		probe?: ProbeRun['probe'];
	}) {
		this.#store = live.store;
		this.#changed = live.changed;
		this.helpers = live.helpers;
		this.#builtins = live.builtins ?? sandbox_providers;
		const { config_dir } = live;
		this.config_dir = config_dir;
		this.folder = join(config_dir, 'sandboxes');
		this.owners = join(config_dir, 'sandbox-owners');
		this.cwd = live.cwd;
		this.session = live.session ?? (() => undefined);
		this.#settings = live.sandbox;
		this.probes = new Probes({
			path: sandbox_probes_path(config_dir),
			folder: this.folder,
			keys: () => this.keys(),
			settings: () => this.#settings?.(),
			probe: live.probe,
			changed: live.changed,
			entries: () => this.providers,
		});

		const prefix = `${workspace_id(live.cwd)}-`;

		this.limits = new SandboxLimits(Infinity, undefined, (time) => {
			const agent = time.name.slice(prefix.length);

			this.#closed.set(
				agent,
				(this.#closed.get(agent) ?? 0) + time.ms,
			);
		});
	}

	get providers(): readonly ProviderEntry[] {
		return [...this.#builtins, ...this.registered_providers()];
	}

	readonly probes: Probes;

	readonly limits: SandboxLimits;
	readonly #closed = new Map<string, number>();

	time_of(agent: string): number | undefined {
		const prefix = `${workspace_id(this.cwd)}-`;

		const running = this.limits
			.running()
			.filter((open) => open.name === prefix + agent);

		if (!this.#closed.has(agent) && !running.length) return;

		return (
			(this.#closed.get(agent) ?? 0) +
			running.reduce((sum, open) => sum + open.ms, 0)
		);
	}

	keys = () => this.#store.keys;

	/** Reads the stored key of every provider that takes one and any saved job secrets. */
	async load_keys() {
		await Promise.all([
			this.#store.load(this.keyed_entries().map((e) => e.id)),
			this.load_job_secrets(),
		]);
	}

	job_secret_names = () => this.#store.job_secret_names();

	job_secret = (name: string) => this.#store.job_secret(name);

	load_job_secrets() {
		return this.#store.load_job_secrets(
			job_secrets_index_path(this.config_dir),
		);
	}

	async save_job_secret(name: string, value: string) {
		await this.#store.save_job_secret(
			job_secrets_index_path(this.config_dir),
			name,
			value,
		);
		this.#changed?.();
	}

	async forget_job_secret(name: string) {
		const removed = await this.#store.forget_job_secret(
			job_secrets_index_path(this.config_dir),
			name,
		);

		this.#changed?.();

		return removed;
	}

	keyed_entries = () => this.providers.filter((e) => e.key);

	settings = () => this.#settings?.();

	plan(): SandboxPlan | undefined {
		const settings = this.#settings?.();

		return (
			settings &&
			sandbox_plan(
				this.keys(),
				settings,
				this.providers,
				this.probes.results,
			)
		);
	}

	places() {
		const ready = () => {
			try {
				return this.plan()?.ready ?? [];
			} catch {
				return [];
			}
		};

		return {
			providers: () => ready().map((r) => r.entry.id),
			text: () => sandbox_text(ready()),
			open: async (
				id: string,
				name: string,
				user_files?: WorkspaceUserFiles,
			) => {
				const settings = this.#settings?.();
				const found = ready().find((r) => r.entry.id === id);

				if (!settings || !found)
					throw new Error(`No sandbox provider ${id} is ready.`);
				this.limits.limit = settings.limit;
				this.limits.longest_life_ms = settings.longest_life_ms;

				const [built] = await build_providers(
					[found],
					this.folder,
					this.limits,
					this.session(),
				);

				const unclaim = claim_owner(
					this.owners,
					sandbox_name(this.cwd, name),
				);

				this.#live.add(name);

				const release = () => {
					this.#live.delete(name);
					unclaim();
				};

				try {
					const opened = await open_sandbox_workspace(
						this.cwd,
						built.provider,
						name,
						this.helpers,
						{
							user_files,
							image: found.options.image
								? {
										name: found.options.image,
										contents: found.image_contents,
									}
								: undefined,
						},
					);

					return {
						...opened,
						close: () => opened.close().finally(release),
					};
				} catch (cause) {
					release();
					throw cause;
				}
			},
		};
	}

	async open_provider(
		id?: string,
		options?: { secrets?: readonly string[] },
	): Promise<{
		id: string;
		label: string;
		provider: SandboxProvider;
	}> {
		const plan = this.plan();

		if (!plan || !plan.ready.length) {
			const hint = id
				? plan?.skipped.find((s) => s.entry.id === id)?.reason
				: undefined;

			throw new Error(
				hint
					? `Sandbox provider ${id} is not ready: ${hint}.`
					: 'No sandbox provider is ready. Run /sandbox to check setup, or /sandbox key <provider> to add a key.',
			);
		}

		const found = id
			? plan.ready.find((r) => r.entry.id === id)
			: plan.ready[0];

		if (!found) {
			const skipped = plan.skipped.find((s) => s.entry.id === id);

			if (skipped)
				throw new Error(
					`Sandbox provider ${id} is not ready: ${skipped.reason}.`,
				);

			throw new Error(
				`Sandbox provider ${id} is not ready. Ready providers: ${plan.ready.map((r) => r.entry.id).join(', ')}.`,
			);
		}

		const create = await found.entry.load();

		return {
			id: found.entry.id,
			label: found.entry.label,
			provider: create({
				folder: this.folder,
				...found.options,
				...(options?.secrets?.length && {
					secrets: options.secrets,
				}),
			}),
		};
	}

	async provider_for(id: string): Promise<SandboxProvider> {
		const providers = await this.#cleanup();
		const built = providers.find((p) => p.entry.id === id);

		if (built && !('reason' in built)) return built.provider;

		if (built && 'reason' in built)
			throw new Error(
				`Sandbox provider ${id} is unavailable: ${built.reason}.`,
			);

		const entry = this.providers.find((p) => p.id === id);

		if (!entry) throw new Error(`Unknown sandbox provider ${id}.`);

		if (entry.key)
			throw new Error(
				`Sandbox provider ${id} has no stored key: /sandbox key ${id}.`,
			);

		const create = await entry.load();

		return create({ folder: this.folder });
	}

	async save(id: string, key: string) {
		const entry = this.providers.find((one) => one.id === id);

		if (!entry?.key) throw new Error(`No sandbox provider ${id}.`);

		if (!key) throw new Error(`${entry.label} needs a key.`);
		const wrong = entry.key.check?.(key);

		if (wrong) throw new Error(wrong);
		await this.#store.save(id, key);
		this.probes.soon();

		return entry.label;
	}

	async forget(id: string) {
		const removed = await this.#store.forget(id);
		this.#changed?.();

		return removed;
	}

	#in_other_window = (name: string) =>
		other_owner(this.owners, name) !== undefined;

	#cleanup() {
		return cleanup_providers(
			this.keys(),
			this.folder,
			this.providers,
			this.settings(),
		);
	}

	async left_over(session?: string): Promise<LeftOver> {
		const running_jobs = new Set(
			(
				await load_jobs(jobs_store_path(this.config_dir)).catch(
					() => [],
				)
			)
				.filter((job) => job.status === 'running')
				.map((job) => job.sandbox_name),
		);

		return left_over(
			await this.#cleanup(),
			this.cwd,
			this.#live,
			(name) => this.#in_other_window(name) || running_jobs.has(name),
			this.probes.running,
			session,
		);
	}

	async #recover(
		built: BuiltProvider | SkippedProvider | undefined,
		sandbox: LeftSandbox,
	): Promise<Recovered> {
		if (!built)
			return {
				ok: false,
				error: this.keyed_entries().some(
					(entry) => entry.id === sandbox.provider,
				)
					? `no ${sandbox.label} key: /sandbox key ${sandbox.provider}`
					: `Sandbox provider ${sandbox.provider} is unavailable.`,
			};

		if ('reason' in built) return { ok: false, error: built.reason };

		if (!sandbox.probe)
			return recover_sandbox(
				this.cwd,
				built.provider,
				sandbox,
				this.helpers,
			);

		try {
			await built.provider.remove(sandbox.name);

			return { ok: true };
		} catch (cause) {
			return {
				ok: false,
				error: error_text(cause),
			};
		}
	}

	async remove(sandboxes: readonly LeftSandbox[]): Promise<Removed> {
		const providers = await this.#cleanup();
		const removed: Removed = { deleted: 0, branches: [], kept: [] };

		await Promise.all(
			sandboxes.map(async (sandbox) => {
				if (this.#in_other_window(sandbox.name))
					return removed.kept.push({
						sandbox,
						error: 'an agent in another svarness window is using it',
					});

				const built = providers.find(
					(p) => p.entry.id === sandbox.provider,
				);

				const recovered = await this.#recover(built, sandbox);

				if (!recovered.ok)
					return removed.kept.push({
						sandbox,
						error: recovered.error,
					});
				removed.deleted += 1;

				if (recovered.branch) removed.branches.push(recovered.branch);
			}),
		);

		return removed;
	}
}
