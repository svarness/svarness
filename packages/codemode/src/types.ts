export type Schema = Record<string, unknown>;

export type Tool = {
	name: string;
	description?: string;
	inputSchema?: Schema;
	outputSchema?: Schema;
	group?: string;
	/** Script path under tools, e.g. workspace.read. Defaults to extensions.<name>. */
	script_path?: string;
	execute(args: unknown, context: { signal: AbortSignal }): unknown;
};

export type ToolInfo = Omit<Tool, 'execute'>;

export type Store = Record<string, unknown>;

export type Writes = { set: Store; delete: string[] };

export type RunOptions = {
	tools?: readonly Tool[];
	/** Prefer one visible path in script search_tools() results. */
	selectTool?: (
		query: string,
		tools: readonly ToolInfo[],
		signal: AbortSignal,
	) => Promise<string | undefined>;
	/** Cancel a queued or running script. Host tools receive a signal too. */
	signal?: AbortSignal;
	/** Execution deadline in milliseconds after the worker is ready. No deadline by default. */
	timeoutMs?: number;
	/** QuickJS heap budget, not a limit on worker or host process memory. */
	memoryLimitBytes?: number;
	/** Initial values for load(). Apply result.storeWrites yourself after success. */
	store?: Store;
};

export type PoolOptions = { maxWorkers?: number; idleMs?: number };

export type Metrics = {
	queueMs: number;
	startupMs: number;
	elapsedMs: number;
	toolMs: number;
	calls: number;
	failures: number;
	inputBytes: number;
	outputBytes: number;
	reused: boolean;
};

export type Failure = {
	kind: 'script' | 'timeout' | 'cancelled' | 'sandbox';
	name?: string;
	message: string;
	stack?: string;
	line?: number;
	column?: number;
};

export type Output =
	| { type: 'text'; text: string }
	| { type: 'image'; data: string; mimeType: string };

export type Outcome =
	| { ok: true; value?: unknown; storeWrites: Writes }
	| { ok: false; error: Failure };

export type Result = Outcome & { output: Output[]; metrics: Metrics };

export type Start = {
	type: 'start';
	run: number;
	code: string;
	tools: ToolInfo[];
	selectTool?: boolean;
	store: Store;
	memoryLimitBytes?: number;
	interrupt: SharedArrayBuffer;
};

export type Search = {
	type: 'search';
	query: string;
	limit?: number;
	preferred?: string;
};

export type FromHost =
	| Start
	| (Search & { run: number; id: number })
	| {
			type: 'result';
			run: number;
			id: number;
			ok: boolean;
			json?: string;
	  };

export type FromWorker =
	| { type: 'ready' }
	| (Search & { run: number; id: number })
	| {
			type: 'call';
			run: number;
			id: number;
			name: string;
			json?: string;
	  }
	| { type: 'output'; run: number; item: Output }
	| { type: 'done'; run: number; outcome: Outcome };
