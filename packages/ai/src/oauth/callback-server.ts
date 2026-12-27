/**
 * Loopback redirect handler for the browser sign-in flows.
 *
 * The terminal binds a port on the loopback interface, the browser is sent to
 * the provider with that redirect URI, and the provider sends the
 * authorization code back here. Remote and headless sessions where the browser
 * cannot reach the loopback port fall back to pasting the final redirect URL.
 *
 * `node:http` is imported inside `start_callback_server` so importing the
 * flows never pulls a Node built-in into a browser bundle.
 */

import type { AuthInteraction } from '../types.ts';
import { is_string } from '../wire-values.ts';
import { LOGIN_CANCELLED } from './device-code.ts';
import { error_page, success_page } from './page.ts';
import { to_error } from './request.ts';

export type CallbackServer<T> = {
	/** The redirect URI the provider was given, with the port actually bound. */
	redirect_uri: string;
	/** The completed sign-in, or undefined when the wait was cancelled. */
	result: Promise<T | undefined>;
	/** Give up waiting without treating it as a failure (the user pasted a code instead). */
	cancel: () => void;
	/** Stop serving and fail any pending wait. */
	close: () => void;
};

export type CallbackServerOptions<T> = {
	provider_name: string;
	host: string;
	port: number;
	path: string;
	/** When set, a callback carrying a different `state` is rejected. */
	state?: string;
	/** Host to put in the redirect URI when it differs from the bound host. */
	redirect_host?: string;
	timeout_ms?: number;
	signal?: AbortSignal;
	complete: (code: string, url: URL) => Promise<T>;
};

type CallbackResponse = {
	writeHead: (
		status: number,
		headers: Record<string, string>,
	) => void;
	end: (body?: string) => void;
};

function redirect_uri_for(
	host: string,
	port: number,
	path: string,
): string {
	return `http://${host.includes(':') ? `[${host}]` : host}:${port}${path}`;
}

export async function start_callback_server<T>(
	options: CallbackServerOptions<T>,
): Promise<CallbackServer<T>> {
	const { signal } = options;

	if (signal?.aborted) throw new Error(LOGIN_CANCELLED);

	const { createServer } = await import('node:http');

	let settle: (value: T | undefined) => void = () => {};
	let fail: (error: Error) => void = () => {};
	let settled = false;
	let claimed = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const result = new Promise<T | undefined>((resolve, reject) => {
		settle = resolve;
		fail = reject;
	});

	// A cancelled or closed wait may never be observed by the caller.
	result.catch(() => undefined);

	const on_abort = () =>
		finish({ error: new Error(LOGIN_CANCELLED) });

	function finish(
		outcome: { value: T | undefined } | { error: Error },
	): void {
		if (settled) return;

		settled = true;
		clearTimeout(timer);
		signal?.removeEventListener('abort', on_abort);

		if ('error' in outcome) fail(outcome.error);
		else settle(outcome.value);
	}

	function send(
		response: CallbackResponse,
		status: number,
		html: string,
	): void {
		response.writeHead(status, {
			'content-type': 'text/html; charset=utf-8',
			'cache-control': 'no-store',
		});
		response.end(html);
	}

	const server = createServer((request, response) => {
		void (async () => {
			const url = new URL(request.url ?? '/', 'http://localhost');

			if (request.method !== 'GET' || url.pathname !== options.path) {
				send(response, 404, error_page('Callback route not found.'));

				return;
			}

			if (
				options.state !== undefined &&
				url.searchParams.get('state') !== options.state
			) {
				send(response, 400, error_page('State mismatch.'));

				return;
			}

			if (claimed || settled) {
				send(
					response,
					409,
					error_page('This sign-in has already been handled.'),
				);

				return;
			}

			const error = url.searchParams.get('error');

			if (error) {
				const description =
					url.searchParams.get('error_description') ?? error;

				send(
					response,
					400,
					error_page(
						`${options.provider_name} authorization failed.`,
						description,
					),
				);
				finish({
					error: new Error(
						`${options.provider_name} authorization failed: ${description}`,
					),
				});

				return;
			}

			const code = url.searchParams.get('code');

			if (!code) {
				send(
					response,
					400,
					error_page('Missing authorization code.'),
				);

				return;
			}

			claimed = true;

			try {
				const value = await options.complete(code, url);

				send(response, 200, success_page(options.provider_name));
				finish({ value });
			} catch (error) {
				const failure = to_error(error);

				send(
					response,
					502,
					error_page(
						`${options.provider_name} sign-in failed.`,
						failure.message,
					),
				);
				finish({ error: failure });
			}
		})();
	});

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(options.port, options.host, () => {
			server.off('error', reject);
			resolve();
		});
	});

	const address = server.address();

	if (!address || is_string(address)) {
		server.close();
		throw new Error(
			'OAuth callback server did not bind to a TCP port',
		);
	}

	server.on('error', (error) => finish({ error }));

	signal?.addEventListener('abort', on_abort, { once: true });

	if (options.timeout_ms !== undefined)
		timer = setTimeout(
			() =>
				finish({
					error: new Error(
						`${options.provider_name} sign-in timed out`,
					),
				}),
			options.timeout_ms,
		);

	return {
		redirect_uri: redirect_uri_for(
			options.redirect_host ?? options.host,
			address.port,
			options.path,
		),
		result,
		cancel: () => {
			if (!claimed) finish({ value: undefined });
		},
		close: () => {
			finish({ error: new Error('OAuth callback server closed') });
			server.close();
			// close() only stops accepting connections. A browser may hold a
			// keep-alive socket that has not sent a request, and that socket stays
			// attached to this server, so a later login on the same port could
			// receive it and fail the state check. The page has been sent by now.
			server.closeAllConnections();
		},
	};
}

export type CallbackOutcome<T> =
	| { type: 'callback'; value: T }
	| { type: 'manual'; input: string };

/**
 * Wait for the browser callback, or for a pasted code or redirect URL when the
 * browser cannot reach the loopback server.
 */
export async function wait_for_callback_or_code<T>(
	interaction: AuthInteraction,
	callback: CallbackServer<T> | undefined,
	prompt: { message: string; placeholder?: string },
): Promise<CallbackOutcome<T>> {
	const manual_abort = new AbortController();
	let manual_error: Error | undefined;

	const manual = interaction
		.prompt({
			type: 'manual_code',
			...prompt,
			signal: manual_abort.signal,
		})
		.then((input) => {
			callback?.cancel();

			return input;
		})
		.catch((cause: unknown) => {
			manual_error = to_error(cause);
			callback?.cancel();

			return undefined;
		});

	try {
		const value = await callback?.result;

		if (manual_error) throw manual_error;

		if (value !== undefined) return { type: 'callback', value };

		const input = await manual;

		if (manual_error) throw manual_error;

		return { type: 'manual', input: input ?? '' };
	} finally {
		manual_abort.abort();
	}
}
