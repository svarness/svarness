/**
 * RFC 8628 device authorization polling, shared by every device-code flow.
 *
 * The server decides the interval and lifetime; this poller enforces the RFC
 * minimums: at least one second between polls, five seconds added after
 * `slow_down`, and no poll after the deadline.
 */

export const LOGIN_CANCELLED = 'Login cancelled';

const TIMEOUT_MESSAGE = 'Device flow timed out';

const SLOW_DOWN_TIMEOUT_MESSAGE =
	'Device flow timed out after one or more slow_down responses. This is often caused by clock drift in WSL or VM environments. Please sync or restart the VM clock and try again.';

/** RFC 8628 section 3.2: 5 seconds when the server omits `interval`. */
const DEFAULT_POLL_INTERVAL_SECONDS = 5;
const MINIMUM_INTERVAL_MS = 1000;

/** RFC 8628 section 3.5: `slow_down` adds five seconds. */
const SLOW_DOWN_INCREMENT_MS = 5000;

export type DeviceCodePoll<T> =
	| { status: 'complete'; value: T }
	| { status: 'pending' }
	| { status: 'slow_down'; interval_seconds?: number }
	| { status: 'failed'; message: string };

export type DeviceCodePollOptions<T> = {
	poll: () => Promise<DeviceCodePoll<T>>;
	interval_seconds?: number;
	expires_in_seconds?: number;
	/** Devices that must wait one interval before their first poll set this. */
	wait_before_first_poll?: boolean;
	signal: AbortSignal;
};

export function abortable_sleep(
	ms: number,
	signal: AbortSignal,
	cancel_message = LOGIN_CANCELLED,
): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(new Error(cancel_message));

			return;
		}

		const on_abort = () => {
			clearTimeout(timeout);
			reject(new Error(cancel_message));
		};

		const timeout = setTimeout(() => {
			signal.removeEventListener('abort', on_abort);
			resolve();
		}, ms);

		signal.addEventListener('abort', on_abort, { once: true });
	});
}

export async function poll_device_code<T>(
	options: DeviceCodePollOptions<T>,
): Promise<T> {
	const { signal } = options;
	const expires_in_seconds = options.expires_in_seconds;

	const deadline =
		expires_in_seconds === undefined
			? Number.POSITIVE_INFINITY
			: Date.now() + expires_in_seconds * 1000;

	let interval_ms = Math.max(
		MINIMUM_INTERVAL_MS,
		Math.floor(
			(options.interval_seconds ?? DEFAULT_POLL_INTERVAL_SECONDS) *
				1000,
		),
	);

	let slow_down_responses = 0;

	if (options.wait_before_first_poll) {
		const remaining = deadline - Date.now();

		if (remaining > 0)
			await abortable_sleep(Math.min(interval_ms, remaining), signal);
	}

	while (Date.now() < deadline) {
		signal.throwIfAborted();

		const result = await options.poll();

		if (result.status === 'complete') return result.value;

		if (result.status === 'failed') throw new Error(result.message);

		if (result.status === 'slow_down') {
			slow_down_responses += 1;
			const interval_seconds = result.interval_seconds;
			interval_ms =
				interval_seconds !== undefined &&
				Number.isFinite(interval_seconds) &&
				interval_seconds > 0
					? Math.max(
							MINIMUM_INTERVAL_MS,
							Math.floor(interval_seconds * 1000),
						)
					: Math.max(
							MINIMUM_INTERVAL_MS,
							interval_ms + SLOW_DOWN_INCREMENT_MS,
						);
		}

		const remaining = deadline - Date.now();

		if (remaining <= 0) break;

		await abortable_sleep(Math.min(interval_ms, remaining), signal);
	}

	throw new Error(
		slow_down_responses > 0
			? SLOW_DOWN_TIMEOUT_MESSAGE
			: TIMEOUT_MESSAGE,
	);
}
