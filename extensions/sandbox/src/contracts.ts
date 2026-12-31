import type { WorkspaceAdapter, WorkspaceHandle } from 'svarness';

export type SandboxNetwork =
	| 'open'
	| 'none'
	| { allow: readonly string[] };

export type ShellResult = {
	stdout: string;
	stderr: string;
	exit_code: number | null;
	timed_out: boolean;
};

export type ShellOptions = {
	signal?: AbortSignal;
	timeout_ms?: number;
	on_output?: (text: string) => void;
	env?: Readonly<Record<string, string>>;
};

export type Sandbox = {
	readonly name: string;
	readonly root: string;
	shell(
		command: string,
		options?: ShellOptions,
	): Promise<ShellResult>;
	read_file(
		path: string,
		max_bytes: number,
		signal?: AbortSignal,
	): Promise<{ path: string; content: Uint8Array }>;
	upload?(
		path: string,
		content: Uint8Array,
		signal?: AbortSignal,
	): Promise<void>;
	download?(path: string, signal?: AbortSignal): Promise<Uint8Array>;
	auto_stop_on_exit?(
		pid: number,
		signal?: AbortSignal,
	): Promise<void>;
	stop(): Promise<void>;
	destroy(): Promise<void>;
};

export type SandboxSettingsText = {
	providers: string;
	images: string;
	size: string;
	network: string;
	sites: string;
	limit: string;
	life: string;
	probe: string;
};

export type SandboxWorkspace = WorkspaceHandle & {
	adapter: WorkspaceAdapter;
	intro: string;
	notes: readonly string[];
};

export type SandboxProvider = {
	readonly id: string;
	open(name: string, signal?: AbortSignal): Promise<Sandbox>;
	list(): Promise<{ name: string; session?: string }[]>;
	exists(name: string): Promise<boolean>;
	remove(name: string): Promise<void>;
};

export type SandboxSize = 'default' | '1' | '2' | '4' | '8';

export type ProviderOptions = {
	folder: string;
	session?: string;
	key?: string;
	image?: string;
	size?: SandboxSize;
	network?: SandboxNetwork;
	longest_life_ms?: number;
	secrets?: readonly string[];
};

export type NetworkKind = 'open' | 'none' | 'allow';

export type ProviderEntry = {
	readonly id: string;
	readonly label: string;
	readonly needs: string;
	readonly key?: {
		readonly format: string;
		check?(key: string): string | undefined;
	};
	readonly image: string;
	readonly image_required: boolean;
	readonly networks: readonly NetworkKind[];
	check_sites(sites: readonly string[]): string | undefined;
	readonly sites_note?: string;
	readonly sizes: boolean;
	load(): Promise<(options: ProviderOptions) => SandboxProvider>;
};

export type ExtensionSandboxProvider = Omit<ProviderEntry, 'key'> & {
	readonly key?: never;
};
