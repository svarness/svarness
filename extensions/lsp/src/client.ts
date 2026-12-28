import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { ExtensionJsonObject } from 'svarness';
import * as v from 'valibot';
import {
	frame_schema,
	hover_schema,
	initialize_schema,
	locations_schema,
	publish_schema,
	pull_schema,
	symbols_schema,
	type Diagnostic,
	type DocumentSymbol,
	type Hover,
	type Location,
	type Message,
	type Position,
} from './protocol.ts';

export type ClientOptions = {
	command: string;
	args: readonly string[];
	root_uri: string;
	language_id: (uri: string) => string;
	env?: NodeJS.ProcessEnv;
	request_timeout_ms?: number;
	on_close?: () => void;
};

export type LspClientLike = {
	start(): Promise<void>;
	stop(): Promise<void>;
	open(uri: string, text: string): void;
	hover(uri: string, at: Position): Promise<Hover | null>;
	definition(uri: string, at: Position): Promise<Location[]>;
	references(
		uri: string,
		at: Position,
		include_declaration: boolean,
	): Promise<Location[]>;
	document_symbols(uri: string): Promise<DocumentSymbol[]>;
	diagnostics(
		uri: string,
		timeout_ms: number,
	): Promise<Diagnostic[] | null>;
};

export class StartError extends Error {
	code?: string;

	constructor(message: string, code?: string) {
		super(message);
		this.name = 'StartError';
		this.code = code;
	}
}

type Pending = {
	settle: (message: Message) => void;
	reject: (error: Error) => void;
	timer: NodeJS.Timeout;
};

type State =
	| { name: 'idle' }
	| { name: 'starting'; proc: ChildProcess }
	| { name: 'ready'; proc: ChildProcess; pull: boolean };

type OpenDocument = { version: number; text: string };

const encode = (message: Message) => {
	const body = Buffer.from(
		JSON.stringify({ jsonrpc: '2.0', ...message }),
		'utf8',
	);

	return Buffer.concat([
		Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'),
		body,
	]);
};

export class LspClient implements LspClientLike {
	readonly #options: ClientOptions;
	#state: State = { name: 'idle' };
	#next_id = 1;
	#pending = new Map<number, Pending>();
	#buffer = Buffer.alloc(0);
	#version = 0;
	#documents = new Map<string, OpenDocument>();
	#diagnostics = new Map<string, Diagnostic[]>();
	readonly #events = new EventEmitter();

	constructor(options: ClientOptions) {
		this.#options = options;
	}

	get #proc() {
		return this.#state.name === 'idle' ? undefined : this.#state.proc;
	}

	async start() {
		const { command, args, env } = this.#options;

		const proc = spawn(command, [...args], {
			stdio: ['pipe', 'pipe', 'pipe'],
			env,
		});

		this.#state = { name: 'starting', proc };

		const failed = new Promise<never>((_, reject) => {
			proc.once('error', (error: NodeJS.ErrnoException) =>
				reject(
					new StartError(`Failed to spawn ${command}`, error.code),
				),
			);
			proc.once('close', () => {
				if (this.#state.name !== 'ready')
					reject(
						new StartError(`${command} closed before it was ready`),
					);
			});
		});

		const spawned = new Promise<void>((resolve) =>
			proc.once('spawn', resolve),
		);

		failed.catch(() => {});
		proc.once('close', () => {
			if (this.#proc === proc) this.#closed();
		});
		proc.stdin?.on('error', () => {});
		proc.stderr?.resume();
		proc.stdout?.on('data', (chunk: Buffer) => {
			if (this.#proc !== proc) return;
			this.#buffer = Buffer.concat([this.#buffer, chunk]);
			this.#drain();
		});

		try {
			await Promise.race([spawned, failed]);

			const { capabilities } = await Promise.race([
				this.#request(
					'initialize',
					this.#initialize_params(),
					initialize_schema,
				),
				failed,
			]);

			this.#send({ method: 'initialized', params: {} });
			this.#state = {
				name: 'ready',
				proc,
				pull: capabilities.diagnosticProvider !== undefined,
			};

			if (this.#options.on_close)
				this.#events.once('closed', this.#options.on_close);
		} catch (error) {
			await this.stop();
			throw error;
		}
	}

	#initialize_params() {
		const { root_uri } = this.#options;

		return {
			processId: process.pid,
			rootUri: root_uri,
			workspaceFolders: [{ uri: root_uri, name: 'workspace' }],
			capabilities: {
				textDocument: {
					diagnostic: {},
					publishDiagnostics: { versionSupport: true },
					hover: { contentFormat: ['markdown', 'plaintext'] },
					definition: { linkSupport: false },
					references: {},
					documentSymbol: {
						hierarchicalDocumentSymbolSupport: true,
					},
				},
				workspace: { workspaceFolders: true },
			},
		};
	}

	open(uri: string, text: string) {
		const existing = this.#documents.get(uri);

		if (existing?.text === text) return;
		const version = ++this.#version;

		this.#documents.set(uri, { version, text });
		this.#diagnostics.delete(uri);

		if (existing)
			this.#send({
				method: 'textDocument/didChange',
				params: {
					textDocument: { uri, version },
					contentChanges: [{ text }],
				},
			});
		else
			this.#send({
				method: 'textDocument/didOpen',
				params: {
					textDocument: {
						uri,
						languageId: this.#options.language_id(uri),
						version,
						text,
					},
				},
			});
	}

	async hover(uri: string, at: Position) {
		return (await this.#at('hover', uri, at, hover_schema)) ?? null;
	}

	definition(uri: string, at: Position) {
		return this.#at('definition', uri, at, locations_schema);
	}

	async references(
		uri: string,
		at: Position,
		include_declaration: boolean,
	) {
		return this.#request(
			'textDocument/references',
			{
				textDocument: { uri },
				position: at,
				context: { includeDeclaration: include_declaration },
			},
			locations_schema,
		);
	}

	document_symbols(uri: string) {
		return this.#request(
			'textDocument/documentSymbol',
			{ textDocument: { uri } },
			symbols_schema,
		);
	}

	#at<T>(
		method: string,
		uri: string,
		position: Position,
		schema: v.GenericSchema<unknown, T>,
	) {
		return this.#request(
			`textDocument/${method}`,
			{ textDocument: { uri }, position },
			schema,
		);
	}

	async diagnostics(
		uri: string,
		timeout_ms: number,
	): Promise<Diagnostic[] | null> {
		const document = this.#documents.get(uri);

		if (!document) return null;
		const known = this.#diagnostics.get(uri);

		if (known) return known;

		if (this.#state.name === 'ready' && this.#state.pull) {
			const response = await this.#request(
				'textDocument/diagnostic',
				{ textDocument: { uri } },
				pull_schema,
				timeout_ms,
			);

			const items = response?.items;

			if (!items || this.#documents.get(uri) !== document)
				return null;
			this.#diagnostics.set(uri, items);

			return items;
		}

		return this.#pushed(uri, document, timeout_ms);
	}

	#pushed(uri: string, document: OpenDocument, timeout_ms: number) {
		return new Promise<Diagnostic[] | null>((resolve, reject) => {
			const done = () => {
				clearTimeout(timer);
				this.#events.off('diagnostics', on_push);
				this.#events.off('closed', on_close);
			};

			const settle = () => {
				done();
				resolve(
					this.#documents.get(uri) === document
						? (this.#diagnostics.get(uri) ?? null)
						: null,
				);
			};

			const on_push = (pushed: string) => {
				if (pushed === uri) settle();
			};

			const on_close = () => {
				done();
				reject(new Error('The language server closed.'));
			};

			const timer = setTimeout(settle, timeout_ms);

			this.#events.on('diagnostics', on_push);
			this.#events.on('closed', on_close);
		});
	}

	async stop() {
		if (this.#state.name === 'ready')
			try {
				await this.#request('shutdown', null, v.unknown(), 1000);
				this.#send({ method: 'exit' });
			} catch {}

		this.#proc?.kill();
		this.#closed();
	}

	#closed() {
		if (this.#state.name === 'idle') return;
		this.#state = { name: 'idle' };

		for (const pending of this.#pending.values()) {
			clearTimeout(pending.timer);
			pending.reject(new Error('The language server closed.'));
		}

		this.#pending.clear();
		this.#buffer = Buffer.alloc(0);
		this.#events.emit('closed');
		this.#documents.clear();
		this.#diagnostics.clear();
	}

	#request<T>(
		method: string,
		params: ExtensionJsonObject | null,
		schema: v.GenericSchema<unknown, T>,
		timeout_ms?: number,
	) {
		return new Promise<T>((resolve, reject) => {
			const id = this.#next_id++;

			const timer = setTimeout(
				() => {
					this.#pending.delete(id);
					reject(new Error(`LSP request ${method} timed out.`));
				},
				timeout_ms ?? this.#options.request_timeout_ms ?? 30_000,
			);

			this.#pending.set(id, {
				settle: ({ error, result }) => {
					const parsed = v.safeParse(schema, result);

					if (error)
						reject(
							new Error(`LSP error ${error.code}: ${error.message}`),
						);
					else if (parsed.success) resolve(parsed.output);
					else
						reject(
							new Error(
								`${method}: unexpected answer. ${v.summarize(parsed.issues)}`,
							),
						);
				},
				reject,
				timer,
			});

			try {
				this.#send({ id, method, params });
			} catch (error) {
				clearTimeout(timer);
				this.#pending.delete(id);
				reject(error);
			}
		});
	}

	#send(message: Message) {
		const stdin = this.#proc?.stdin;

		if (!stdin?.writable)
			throw new Error('The language server is not running.');
		stdin.write(encode(message));
	}

	#drain() {
		for (;;) {
			const end = this.#buffer.indexOf('\r\n\r\n');

			if (end === -1) return;

			const length = /Content-Length:\s*(\d+)/i.exec(
				this.#buffer.subarray(0, end).toString('ascii'),
			)?.[1];

			if (!length) {
				this.#buffer = this.#buffer.subarray(end + 4);
				continue;
			}

			const start = end + 4;
			const stop = start + Number(length);

			if (this.#buffer.length < stop) return;

			const body = this.#buffer
				.subarray(start, stop)
				.toString('utf8');

			this.#buffer = this.#buffer.subarray(stop);

			const message = v.safeParse(frame_schema, body);

			if (message.success) this.#handle(message.output);
		}
	}

	#handle(message: Message) {
		const id = message.id == null ? NaN : Number(message.id);
		const pending = this.#pending.get(id);

		if (pending) {
			this.#pending.delete(id);
			clearTimeout(pending.timer);

			pending.settle(message);

			return;
		}

		if (message.method === 'textDocument/publishDiagnostics')
			return this.#published(
				v.safeParse(publish_schema, message.params),
			);

		if (
			message.method &&
			message.id != null &&
			this.#proc?.stdin?.writable
		)
			this.#send({ id: message.id, result: null });
	}

	#published(parsed: v.SafeParseResult<typeof publish_schema>) {
		if (!parsed.success) return;
		const { uri, version, diagnostics } = parsed.output;
		const document = this.#documents.get(uri);

		if (
			!document ||
			(version != null && version !== document.version)
		)
			return;
		this.#diagnostics.set(uri, diagnostics);
		this.#events.emit('diagnostics', uri);
	}
}
