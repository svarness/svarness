/**
 * The JavaScript that is evaluated inside every VM before the script runs.
 *
 * {@link PRELUDE_SOURCE} is this file's own function text, so the prelude is
 * written, type-checked and formatted like the rest of the package. Its body
 * must stay self-contained: it cannot refer to anything outside the function,
 * because only the function itself ends up in the VM.
 */

type Bridge = (
	kind: string,
	a?: string | number | boolean,
	b?: string,
	c?: string,
) => void;

type Pending = {
	resolve(value: unknown): void;
	reject(error: unknown): void;
};

/**
 * Evaluated as `(bridge, tools_json, store_json) => { settle, run, stalled }`.
 *
 * The bridge stays in a closure and the script only ever sees the globals built
 * on top of it, so it cannot call, replace or inspect the host boundary. Values
 * cross as JSON text and are parsed on this side. `isolate()` makes the
 * built-ins the prelude itself relies on read-only first: without it a script
 * that patches `Array.prototype.toJSON` could forge the JSON the host receives.
 *
 * `settle(id, ok, json)` answers a pending call. `run(fn)` starts the script and
 * reports its outcome. `stalled()` reports a script that waits on nothing: with
 * no timers and no I/O, a promise nobody can settle never resumes it.
 */
function prelude(
	bridge: Bridge,
	tools_json: string,
	store_json: string,
) {
	'use strict';

	const max_store_value_chars = 256 * 1024;
	const max_store_total_chars = 1024 * 1024;
	const max_output_chars = 16 * 1024 * 1024;
	const max_output_items = 100_000;

	// Captured first, so a patched built-in cannot change how the prelude
	// serializes or parses what it sends to the host.
	const stringify = JSON.stringify;
	const parse = JSON.parse;
	const ErrorValue = Error;
	const TypeErrorValue = TypeError;
	const RangeErrorValue = RangeError;

	/**
	 * Freeze every object reachable from the built-in globals, and make the
	 * built-in globals read-only. The prelude shares these built-ins with the
	 * script, so an unfrozen prototype the prelude uses (`toJSON`, `then`,
	 * `parse`) is a way for the script to lie to the host.
	 */
	function isolate(): void {
		const overridable = [
			'constructor',
			'name',
			'message',
			'toString',
			'toLocaleString',
			'valueOf',
			'toJSON',
		];

		const seen = new Set<unknown>();
		const queue: Record<PropertyKey, unknown>[] = [];

		seen.add(globalThis);

		/** What the walk freezes: a built-in object, including a function. */
		function table(
			value: unknown,
		): value is Record<PropertyKey, unknown> {
			return (
				(typeof value === 'object' && value !== null) ||
				typeof value === 'function'
			);
		}

		function add(value: unknown): void {
			if (!table(value)) return;

			if (seen.has(value)) return;

			seen.add(value);
			queue.push(value);
		}

		// A read-only data property on a prototype also blocks an own property
		// of the same name on an instance (the "override mistake"), which would
		// break `this.name = ...` in an Error subclass. The properties scripts
		// commonly override become accessors that define an own property
		// instead, and still refuse a write that would replace the built-in.
		function allow_override(
			object: Record<PropertyKey, unknown>,
			key: PropertyKey,
			held: unknown,
			enumerable: boolean,
		): void {
			// Methods have no own prototype. A constructor here would add another
			// prototype.constructor to the graph on every iteration.
			const descriptor = {
				get(): unknown {
					return held;
				},

				set(this: unknown, next: unknown): void {
					if (this === object) {
						throw new TypeErrorValue(
							'Cannot assign to read only property ' +
								String(key) +
								' of a built-in',
						);
					}

					if (
						(typeof this !== 'object' || this === null) &&
						typeof this !== 'function'
					) {
						return;
					}

					Object.defineProperty(this, key, {
						value: next,
						writable: true,
						enumerable: true,
						configurable: true,
					});
				},
				enumerable,
				configurable: false,
			};

			Object.defineProperty(object, key, descriptor);
			Object.values(descriptor).forEach(add);
		}

		for (const key of Reflect.ownKeys(globalThis)) {
			const descriptor = Object.getOwnPropertyDescriptor(
				globalThis,
				key,
			)!;

			// The value, and any accessor's getter and setter, are built-ins the
			// script must not be able to patch.
			Object.values(descriptor).forEach(add);

			// The script may still create globals of its own, but cannot swap a
			// built-in for one of its own.
			if ('value' in descriptor && descriptor.configurable) {
				Object.defineProperty(globalThis, key, {
					writable: false,
					configurable: false,
				});
			}
		}

		// Intrinsics that are only reachable from instances, not from a global.
		add(Object.getPrototypeOf(function* () {}));
		add(Object.getPrototypeOf(async function () {}));
		add(Object.getPrototypeOf(async function* () {}));
		add(Object.getPrototypeOf(Int8Array));
		add(Object.getPrototypeOf([]));
		add(Object.getPrototypeOf([][Symbol.iterator]()));
		add(Object.getPrototypeOf(new Map()[Symbol.iterator]()));
		add(Object.getPrototypeOf(new Set()[Symbol.iterator]()));
		add(Object.getPrototypeOf(''[Symbol.iterator]()));
		add(Object.getPrototypeOf(/a/[Symbol.matchAll]('')));

		while (queue.length > 0) {
			const object = queue.pop();

			if (object === undefined) break;

			add(Object.getPrototypeOf(object));

			for (const key of Reflect.ownKeys(object)) {
				const descriptor = Object.getOwnPropertyDescriptor(
					object,
					key,
				);

				if (descriptor === undefined) continue;

				if ('value' in descriptor) {
					add(descriptor.value);

					if (
						descriptor.writable === true &&
						descriptor.configurable === true &&
						(object === Object.prototype ||
							(typeof key === 'string' && overridable.includes(key)))
					) {
						allow_override(
							object,
							key,
							descriptor.value,
							descriptor.enumerable === true,
						);
					}
				} else {
					// An accessor's getter and setter are functions the script can
					// reach through the property, so they are frozen too.
					Object.values(descriptor).forEach(add);
				}
			}

			Object.freeze(object);
		}
	}

	isolate();

	const pending = new Map<number, Pending>();
	let next_id = 1;
	let finished = false;

	/** Thrown by exit() after it has reported success, to unwind the script. */
	const EXIT = Object.freeze({});

	const array_join = Array.prototype.join;

	/**
	 * Report a script promise's outcome. `Promise.prototype` is frozen by
	 * `isolate()`, so the lookup cannot be redirected by the script.
	 */
	function chain(
		promise: Promise<unknown>,
		on_ok: (value: unknown) => void,
		on_error: (error: unknown) => void,
	): void {
		void Promise.prototype.then.call(promise, on_ok, on_error);
	}

	function done(
		ok: boolean,
		payload?: string,
		writes?: string,
	): void {
		if (finished) return;

		finished = true;
		bridge('done', ok, payload, writes);
	}

	function serialize(value: unknown): string | undefined {
		return value === undefined ? undefined : stringify(value);
	}

	/**
	 * QuickJS stacks list frames only, so the head reads `Name: message` like a
	 * Node error. A script that declares a name of its own (`const api = ...`)
	 * hides the global of that name, and QuickJS only says it is uninitialized.
	 */
	function message_of(error: {
		name?: unknown;
		message?: unknown;
	}): string {
		const message = String(error.message);

		const hidden =
			error.name === 'ReferenceError'
				? /^(\S+) is not initialized$/.exec(message)
				: null;

		const name = hidden === null ? undefined : hidden[1];

		return name !== undefined && name in globalThis
			? message +
					': the script declares its own ' +
					name +
					', which hides the global ' +
					name +
					'; name the variable differently'
			: message;
	}

	function error_text(error: {
		name?: unknown;
		message?: unknown;
		stack?: unknown;
	}): string {
		const head = error.message
			? String(error.name) + ': ' + message_of(error)
			: String(error.name);

		const frames =
			typeof error.stack === 'string'
				? error.stack
						.split('\n')
						.filter(
							(line) =>
								line.trim() !== '' &&
								!line.includes('codemode-prelude.js'),
						)
				: [];

		return array_join.call([head].concat(frames), '\n');
	}

	/** The string form of a value JSON writes as nothing: a function's source, or `[object Object]`. */
	function string_form(value: unknown): string {
		return String(value);
	}

	function format(value: unknown): string {
		if (typeof value === 'string') return value;

		if (value instanceof ErrorValue) return error_text(value);

		// JSON.stringify writes NaN and Infinity as null.
		if (typeof value === 'number') return String(value);

		try {
			const json = stringify(value);

			return json === undefined ? string_form(value) : json;
		} catch {
			return string_form(value);
		}
	}

	/**
	 * The host requires string fields, and a script can set any value on an
	 * error, so they are coerced. A value whose coercion throws gets a
	 * placeholder instead of breaking the report.
	 */
	function describe_error(error: unknown): string {
		try {
			if (error instanceof ErrorValue) {
				return stringify({
					name: String(error.name),
					message: message_of(error),
					stack: error_text(error),
				});
			}

			return stringify({ message: String(format(error)) });
		} catch {
			return stringify({
				message: 'The script threw a value that cannot be described',
			});
		}
	}

	/** Call the host, with one argument for a tool and the argument list for a global. */
	function caller(
		kind: 'call' | 'global',
		name: string,
		spread: boolean,
	) {
		return (...args: unknown[]) =>
			new Promise((resolve, reject) => {
				let json: string | undefined;

				try {
					json = serialize(spread ? args : args[0]);
				} catch (error) {
					reject(error);

					return;
				}

				const id = next_id++;

				pending.set(id, { resolve, reject });
				bridge(kind, id, name, json);
			});
	}

	// ------------------------------------------------------------------
	// tools and ALL_TOOLS
	// ------------------------------------------------------------------

	const tools: Record<string, unknown> = Object.create(null);
	const all_tools: { name: string; description: string }[] = [];

	const catalog: {
		name: string;
		description: string;
		parts: string[];
	}[] = parse(tools_json);

	const comparable = (name: string): string =>
		name.toLowerCase().replace(/[^a-z0-9]/g, '');

	/** Edit distance between two names, or `max + 1` once it passes `max`. */
	const distance = (a: string, b: string, max: number): number => {
		if (Math.abs(a.length - b.length) > max) return max + 1;

		let previous: number[] = [];

		for (let at = 0; at <= b.length; at++) previous.push(at);

		for (let row = 1; row <= a.length; row++) {
			const next: number[] = [row];

			for (let at = 1; at <= b.length; at++) {
				const swap = a[row - 1] === b[at - 1] ? 0 : 1;

				next.push(
					Math.min(
						(next[at - 1] ?? 0) + 1,
						(previous[at] ?? 0) + 1,
						(previous[at - 1] ?? 0) + swap,
					),
				);
			}

			previous = next;
		}

		const result = previous[b.length] ?? 0;

		return result > max ? max + 1 : result;
	};

	/** Whether a member's name is close enough to suggest for a missing one. */
	const similar = (name: string, missing: string): boolean => {
		if (missing === '') return false;

		const other = comparable(name);
		const text = comparable(missing);
		const max = text.length > 4 ? 2 : 1;

		return (
			other.includes(text) ||
			text.includes(other) ||
			distance(other, text, max) <= max
		);
	};

	/** A frozen namespace. Misspellings get suggestions, never implicit dispatch. */
	function member(
		table: Record<string, unknown>,
		prefix: string,
		names: string[],
	) {
		const label = prefix === '' ? 'tools' : 'tools.' + prefix;

		return new Proxy(table, {
			// The target is a frozen, null-prototype table of string keys, so a
			// symbol lookup can never find a value.
			get(object, property) {
				if (typeof property !== 'string') return undefined;

				if (
					property in object ||
					property === 'then' ||
					property === 'toJSON'
				) {
					return object[property];
				}

				const wanted = comparable(property);

				const exact = names.filter(
					(name) => comparable(name) === wanted,
				);

				const close =
					exact.length > 0
						? exact
						: names.filter((name) => similar(name, property));

				let message = label + '.' + property + ' does not exist.';

				if (close.length > 0) {
					message +=
						' Did you mean ' +
						array_join.call(
							close.slice(0, 5).map((name) => label + '.' + name),
							', ',
						) +
						'?';
				} else if (names.length <= 20) {
					message +=
						' Available: ' + array_join.call(names, ', ') + '.';
				}

				message +=
					' ALL_TOOLS lists every tool and await describe_tool(name) shows its arguments.';

				throw new TypeErrorValue(message);
			},
		});
	}

	// Only the host bridge sees the registered name. Discovery and the guest
	// use the same path, including for a tool without a custom script path.
	const tables = new Map<
		string,
		{
			parent: Record<string, unknown>;
			part: string;
			table: Record<string, unknown>;
		}
	>();

	for (const { name, description, parts } of catalog) {
		const path = parts.join('.');
		all_tools.push(Object.freeze({ name: path, description }));
		let table = tools;
		let prefix = '';

		for (const part of parts.slice(0, -1)) {
			prefix = prefix ? prefix + '.' + part : part;
			let entry = tables.get(prefix);

			if (!entry) {
				entry = { parent: table, part, table: Object.create(null) };
				tables.set(prefix, entry);
			}

			table = entry.table;
		}

		table[parts[parts.length - 1]] = caller('call', name, false);
	}

	for (const [prefix, entry] of tables) {
		entry.parent[entry.part] = member(
			entry.table,
			prefix,
			Object.keys(entry.table),
		);
	}

	for (const entry of tables.values()) Object.freeze(entry.table);

	Object.freeze(tools);
	Object.freeze(all_tools);

	const tools_proxy = member(tools, '', Object.keys(tools));

	// ------------------------------------------------------------------
	// output
	// ------------------------------------------------------------------

	let output_chars = 0;
	let output_items = 0;

	/**
	 * Past the output limits the script fails: done() reports the error, so
	 * catching it does not resume output, and the host ends the run.
	 */
	function output(
		kind: string,
		data: string,
		mime_type?: string,
	): void {
		if (finished) return;

		output_chars += data.length;
		output_items++;

		if (
			output_chars > max_output_chars ||
			output_items > max_output_items
		) {
			const error = new RangeErrorValue(
				'script output exceeded the limit of ' +
					max_output_chars +
					' characters or ' +
					max_output_items +
					' text(), image(), and console calls. Print a summary instead, or write large data to a file with a tool.',
			);

			done(false, describe_error(error));
			throw error;
		}

		bridge('output', kind, data, mime_type);
	}

	/** Primitives become their string form, everything else JSON. */
	function output_text(value: unknown): string {
		if (
			value === undefined ||
			value === null ||
			(typeof value !== 'object' && typeof value !== 'function')
		) {
			return String(value);
		}

		const json = stringify(value);

		return json === undefined ? string_form(value) : json;
	}

	function text(value: unknown): void {
		let rendered: string;

		try {
			rendered = output_text(value);
		} catch (error) {
			throw new TypeErrorValue(
				error instanceof ErrorValue ? error.message : String(error),
			);
		}

		output('text', rendered);
	}

	const image_expects =
		'image expects a non-empty image URL string, an object with image_url, or an image block { type: "image", data, mimeType }';

	function image_url(value: unknown): string {
		if (typeof value === 'string') return value;

		if (
			typeof value !== 'object' ||
			value === null ||
			Array.isArray(value)
		)
			throw new TypeErrorValue(image_expects);

		const candidate = value as {
			image_url?: unknown;
			type?: unknown;
			data?: unknown;
		};

		if (candidate.image_url !== undefined) {
			if (typeof candidate.image_url !== 'string')
				throw new TypeErrorValue(image_expects);

			return candidate.image_url;
		}

		if (typeof candidate.type !== 'string')
			throw new TypeErrorValue(image_expects);

		if (candidate.type !== 'image')
			throw new TypeErrorValue(
				'image only accepts image blocks, got "' +
					candidate.type +
					'"',
			);

		if (typeof candidate.data !== 'string' || candidate.data === '')
			throw new TypeErrorValue('image expected image block data');

		if (candidate.data.toLowerCase().startsWith('data:'))
			return candidate.data;

		return 'data:;base64,' + candidate.data;
	}

	// Base64 of the signatures providers accept inline (PNG, JPEG except
	// JPEG-LS, GIF, "RIFF....WEBP"). Signatures start at byte 0, so their
	// encodings are prefixes of the encoded data.
	const image_signatures: [string, RegExp][] = [
		['image/png', /^iVBORw0KGg/],
		['image/jpeg', /^[/]9j[/](?!9)/],
		['image/gif', /^R0lGOD[dl]h/],
		['image/webp', /^UklG.{8}RUJQ/],
	];

	function image(value: unknown): void {
		const url = image_url(value);

		if (url === '') throw new TypeErrorValue(image_expects);

		const colon = url.indexOf(':');

		const scheme =
			colon === -1 ? '' : url.slice(0, colon).toLowerCase();

		if (scheme === 'http' || scheme === 'https') {
			throw new TypeErrorValue(
				'remote image URLs are not supported in tool outputs. Pass a base64 data URI instead',
			);
		}

		const comma = url.indexOf(',');

		const header =
			comma === -1 ? [] : url.slice(colon + 1, comma).split(';');

		const base64 =
			scheme === 'data' &&
			comma !== -1 &&
			header.slice(1).some((part) => part.toLowerCase() === 'base64');

		if (!base64)
			throw new TypeErrorValue(
				'invalid image output. Pass a base64 data URI instead',
			);

		// A provider rejects the whole request on a bad image, and a saved
		// block would be resent on every later turn. Wrapped base64 is joined
		// back up, and the detected type wins over the declared one.
		const data = url.slice(comma + 1).replace(/\s+/g, '');

		if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
			throw new TypeErrorValue(
				'invalid image output. The image data is not valid base64 (truncated or corrupted?)',
			);

		const head = data.slice(0, 16);

		const signature = image_signatures.find(([, pattern]) =>
			pattern.test(head),
		);

		if (signature === undefined)
			throw new TypeErrorValue(
				'invalid image output. The image data is not a PNG, JPEG, GIF, or WebP image',
			);

		output('image', data, signature[0]);
	}

	const console_object: Record<string, (...args: unknown[]) => void> =
		{};

	for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
		console_object[level] = (...args: unknown[]) => {
			output('console', args.map(format).join(' '));
		};
	}

	Object.freeze(console_object);

	// ------------------------------------------------------------------
	// store and load
	// ------------------------------------------------------------------

	// key -> JSON text. Sizes count key and JSON characters.
	const stored = new Map<string, string>(
		Object.entries(parse(store_json)),
	);

	const writes = new Map<string, string | undefined>();
	let stored_chars = 0;

	for (const entry of stored)
		stored_chars += entry[0].length + entry[1].length;

	const store_hint =
		'store() is for small state such as IDs or summaries. Show images with image(), keep large data in variables, or write it to a file with a tool.';

	function check_key(name: string, key: unknown): void {
		if (typeof key !== 'string')
			throw new TypeErrorValue(name + '() key must be a string');
	}

	function store(key: string, value: unknown): void {
		check_key('store', key);

		const previous = stored.has(key)
			? key.length + stored.get(key)!.length
			: 0;

		if (value === undefined) {
			stored.delete(key);
			stored_chars -= previous;
			writes.set(key, undefined);

			return;
		}

		let json: string | undefined;

		try {
			json = stringify(value);
		} catch (error) {
			throw new TypeErrorValue(
				'store(' +
					stringify(key) +
					') value is not JSON-serializable: ' +
					format(error),
			);
		}

		if (json === undefined)
			throw new TypeErrorValue(
				'store(' +
					stringify(key) +
					') value is not JSON-serializable',
			);

		if (json.length > max_store_value_chars) {
			throw new RangeErrorValue(
				'store(' +
					stringify(key) +
					') value has ' +
					json.length +
					' characters of JSON, more than the limit of ' +
					max_store_value_chars +
					'. ' +
					store_hint,
			);
		}

		const next = stored_chars - previous + key.length + json.length;

		if (next > max_store_total_chars) {
			throw new RangeErrorValue(
				'store is full: stored values would exceed ' +
					max_store_total_chars +
					' characters of JSON. Delete keys with store(key, undefined). ' +
					store_hint,
			);
		}

		stored.set(key, json);
		stored_chars = next;
		writes.set(key, json);
	}

	function load(key: string): unknown {
		check_key('load', key);

		const json = stored.get(key);

		return json === undefined ? undefined : parse(json);
	}

	function serialize_writes(): string {
		const set: Record<string, unknown> = Object.create(null);
		const remove: string[] = [];

		for (const entry of writes) {
			if (entry[1] === undefined) remove.push(entry[0]);
			else set[entry[0]] = parse(entry[1]);
		}

		return stringify({ set, delete: remove });
	}

	// ------------------------------------------------------------------
	// exit and the discovery globals
	// ------------------------------------------------------------------

	function exit(): never {
		let json: string | undefined;

		try {
			json = serialize_writes();
		} catch (error) {
			done(false, describe_error(error));
			throw EXIT;
		}

		done(true, undefined, json);
		throw EXIT;
	}

	const describe_tool = caller('global', 'describe_tool', true);
	const search_tools = caller('global', 'search_tools', true);
	const api = caller('global', 'api', true);

	const expose = (name: string, value: unknown): void => {
		Object.defineProperty(globalThis, name, {
			value,
			enumerable: true,
		});
	};

	// Each call goes through its usual dispatch path; keep successful values
	// when one independent input fails, in the same order as the inputs.
	expose(
		'gather',
		(tool: (args: unknown) => Promise<unknown>, inputs: unknown[]) =>
			Promise.all(
				inputs.map(async (input) => {
					try {
						return { ok: true, value: await tool(input) };
					} catch (error) {
						if (error === EXIT) throw error;

						return {
							ok: false,
							error:
								error instanceof ErrorValue
									? error.message
									: String(error),
						};
					}
				}),
			),
	);
	expose('tools', tools_proxy);
	expose('ALL_TOOLS', all_tools);
	expose('console', console_object);
	expose('text', text);
	expose('image', image);
	expose('exit', exit);
	expose('store', store);
	expose('load', load);
	expose('describe_tool', describe_tool);
	expose('search_tools', search_tools);
	expose('api', api);

	return {
		/** Answer a pending call. A rejection carries the host's message text as JSON. */
		settle(id: number, ok: boolean, json: string | undefined): void {
			const entry = pending.get(id);

			if (entry === undefined) return;

			pending.delete(id);

			if (!ok) {
				let message = json === undefined ? 'The call failed.' : json;

				try {
					const parsed = parse(json!);

					if (typeof parsed === 'string') message = parsed;
				} catch {}

				entry.reject(new ErrorValue(message));

				return;
			}

			let value: unknown;

			try {
				value = json === undefined ? undefined : parse(json);
			} catch (error) {
				entry.reject(error);

				return;
			}

			entry.resolve(value);
		},

		run(fn: () => Promise<unknown>): void {
			let promise: Promise<unknown>;

			try {
				promise = fn();
			} catch (error) {
				done(false, describe_error(error));

				return;
			}

			chain(
				promise,
				(value) => {
					let json: string | undefined;

					try {
						json = serialize(value);
					} catch (error) {
						done(false, describe_error(error));

						return;
					}

					let writes_json: string;

					try {
						writes_json = serialize_writes();
					} catch (error) {
						done(false, describe_error(error));

						return;
					}

					done(true, json, writes_json);
				},
				(error: unknown) => {
					done(false, describe_error(error));
				},
			);
		},

		stalled(): boolean {
			if (finished || pending.size > 0) return false;

			done(
				false,
				stringify({
					name: 'Error',
					message:
						'The script is waiting on a promise that can never settle: no tool call is pending, and timers do not exist here.',
				}),
			);

			return true;
		},
	};
}

/** The prelude as the VM sees it: the function above, evaluated as an expression. */
export const PRELUDE_SOURCE = `(${prelude.toString()})`;
