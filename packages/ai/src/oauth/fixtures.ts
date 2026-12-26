/**
 * Offline fixtures for the OAuth flow tests.
 *
 * Tests replace `globalThis.fetch` with a table of canned responses, so the
 * flows run their real request code with no network. Any request that is not
 * in the table fails the test: a flow must not reach a provider silently.
 * Loopback requests back to the test's own callback server are passed through
 * to the real fetch.
 */

import { get } from 'node:http';
import * as v from 'valibot';
import type {
	AuthEvent,
	AuthInteraction,
	AuthPrompt,
	JsonValue,
} from '../types.ts';
import { is_string, wire_object } from '../wire-values.ts';

export const real_fetch = globalThis.fetch;

export type RecordedRequest = {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: string;
};

export type Reply =
	| Response
	| ((request: RecordedRequest) => Response | Promise<Response>);

export type Transport = {
	requests: RecordedRequest[];
	restore: () => void;
};

export function json_response(
	body: JsonValue,
	status = 200,
): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' },
	});
}

export function text_response(text: string, status = 200): Response {
	return new Response(text, { status });
}

function is_loopback(url: string): boolean {
	const parsed = new URL(url);

	return (
		parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
	);
}

/**
 * Ask a callback server for a redirect, the way a browser would.
 *
 * Uses `node:http` directly rather than `fetch`, so a test never depends on the
 * global fetch state a flow or another test installed, and no keep-alive socket
 * outlives the server.
 */
export function loopback_get(
	url: string,
): Promise<{ status: number; text: string }> {
	return new Promise((resolve, reject) => {
		const request = get(
			new URL(url),
			{ agent: false, headers: { connection: 'close' } },
			(response) => {
				let text = '';

				response.setEncoding('utf8');
				response.on('data', (chunk: string) => {
					text += chunk;
				});
				response.on('end', () =>
					resolve({ status: response.statusCode ?? 0, text }),
				);
			},
		);

		request.setTimeout(5000, () => {
			request.destroy(new Error(`No answer from ${url}`));
		});
		request.on('error', reject);
	});
}

/** Install canned replies keyed by `METHOD url`, returning every recorded request. */
export function install_transport(
	routes: Record<string, Reply>,
): Transport {
	const requests: RecordedRequest[] = [];
	const original = globalThis.fetch;

	globalThis.fetch = async (
		input: RequestInfo | URL,
		init?: RequestInit,
	) => {
		const url = is_string(input)
			? input
			: input instanceof URL
				? input.href
				: input.url;

		if (is_loopback(url)) return original(input, init);

		const method = (init?.method ?? 'GET').toUpperCase();

		const headers = Object.fromEntries(
			new Headers(init?.headers).entries(),
		);

		const body = is_string(init?.body) ? init.body : '';
		const request: RecordedRequest = { url, method, headers, body };

		requests.push(request);

		const route = routes[`${method} ${url}`];

		if (!route)
			throw new Error(`Unexpected request: ${method} ${url}`);

		return route instanceof Response ? route : route(request);
	};

	return {
		requests,
		restore: () => {
			globalThis.fetch = original;
		},
	};
}

/** Install canned replies for one test and restore the real fetch when it ends. */
export function transport_for(
	context: import('node:test').TestContext,
	routes: Record<string, Reply>,
): Transport {
	const transport = install_transport(routes);

	context.after(() => transport.restore());

	return transport;
}

export type Answer =
	| string
	| Error
	| (() => string | Promise<string>);

export type TestInteraction = {
	interaction: AuthInteraction & { signal: AbortSignal };
	events: AuthEvent[];
	prompts: AuthPrompt[];
	/**
	 * Resolve when an event of this type is notified. Pending `failure` rejects
	 * the wait instead, so a flow that fails before notifying cannot leave the
	 * test waiting forever.
	 */
	wait_for_event: (
		type: AuthEvent['type'],
		failure?: Promise<unknown>,
	) => Promise<AuthEvent>;
	/** Abort the flow's signal, as cancelling the login panel does. */
	cancel: () => void;
};

/**
 * Answers prompts from `answers` in order. A prompt with no queued answer stays
 * pending until its prompt signal aborts, which is how the callback-versus-paste
 * race behaves in the terminal. A function answer runs at prompt time, so it can
 * read an event the flow notified just before asking.
 */
export function make_interaction(
	context: import('node:test').TestContext,
	options: {
		answers?: Answer[];
		signal?: AbortSignal;
	} = {},
): TestInteraction {
	const answers = [...(options.answers ?? [])];
	const events: AuthEvent[] = [];
	const prompts: AuthPrompt[] = [];

	const waiters: {
		type: AuthEvent['type'];
		resolve: (event: AuthEvent) => void;
	}[] = [];

	const controller = new AbortController();
	const signal = options.signal ?? controller.signal;

	// Abort at the end of the test so a flow still waiting on a callback closes
	// its loopback server instead of leaving the process with an open handle.
	context.after(() => controller.abort());

	const interaction = {
		signal,
		prompt(prompt: AuthPrompt): Promise<string> {
			prompts.push(prompt);

			const next = answers.shift();

			if (next instanceof Error) return Promise.reject(next);

			if (is_string(next)) return Promise.resolve(next);

			// The only answer left is the function one, run in a microtask so it
			// can read an event the flow notified just before asking.
			if (next !== undefined) return Promise.resolve().then(next);

			return new Promise<string>((_, reject) => {
				if (!prompt.signal) return;

				if (prompt.signal.aborted) {
					reject(new Error('Cancelled'));

					return;
				}

				prompt.signal.addEventListener(
					'abort',
					() => reject(new Error('Cancelled')),
					{ once: true },
				);
			});
		},
		notify(event: AuthEvent): void {
			events.push(event);

			// Iterate a copy: resolving a waiter can notify again and splice this list.
			const waiting = [...waiters];

			for (const waiter of waiting) {
				if (waiter.type !== event.type) continue;

				waiters.splice(waiters.indexOf(waiter), 1);
				waiter.resolve(event);
			}
		},
	};

	return {
		interaction,
		events,
		prompts,
		cancel: () => controller.abort(),
		wait_for_event(type, failure) {
			const existing = events.find((event) => event.type === type);

			if (existing) return Promise.resolve(existing);

			const awaited = new Promise<AuthEvent>((resolve) =>
				waiters.push({ type, resolve }),
			);

			if (!failure) return awaited;

			return Promise.race([
				awaited,
				failure.then(() => {
					throw new Error(
						`The flow finished without notifying ${type}`,
					);
				}),
			]);
		},
	};
}

/** The URL query value `name` of `url`. */
export function query_value(url: string, name: string): string {
	const value = new URL(url).searchParams.get(name);

	if (value === null)
		throw new Error(`${url} has no ${name} parameter`);

	return value;
}

/** A synthetic JWT whose payload carries the ChatGPT account claim. */
export function chatgpt_access_token(account_id: string): string {
	const encode = (value: JsonValue) =>
		Buffer.from(JSON.stringify(value)).toString('base64url');

	const header = encode({ alg: 'none', typ: 'JWT' });

	const payload = encode({
		'https://api.openai.com/auth': { chatgpt_account_id: account_id },
	});

	return `${header}.${payload}.signature`;
}

export function form_body(
	request: RecordedRequest,
): Record<string, string> {
	return Object.fromEntries(new URLSearchParams(request.body));
}

/** A recorded JSON request body, parsed as an object the caller can inspect. */
export function json_body(request: RecordedRequest) {
	return v.parse(wire_object, JSON.parse(request.body));
}
