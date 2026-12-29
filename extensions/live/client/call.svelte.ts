import * as v from 'valibot';
import { create_delegation } from './delegation.ts';
import {
	parse_event,
	read_replies,
	type ClientEvent,
	type LiveEvent,
	type SessionReply,
} from './events.ts';
import { append_speech, type Caption } from './transcript.ts';

const session_schema = v.object({
	sdp: v.optional(v.string()),
	error: v.optional(v.string()),
});

function stop(stream?: MediaStream) {
	stream?.getTracks().forEach((track) => track.stop());
}

async function gather_ice(
	peer: RTCPeerConnection,
	signal: AbortSignal,
) {
	if (peer.iceGatheringState === 'complete') return;
	await new Promise<void>((resolve, reject) => {
		peer.onicegatheringstatechange = () => {
			if (peer.iceGatheringState === 'complete') resolve();
		};

		signal.addEventListener('abort', () => reject(signal.reason), {
			once: true,
		});
	});
}

export class Call {
	phase = $state<'Connecting' | 'Live' | 'Ending' | 'Ended'>(
		'Connecting',
	);
	notice = $state('');
	agent = $state('');
	lines = $state<Caption[]>([]);
	muted = $state(false);
	mute_request = $state('');
	can_share = $state(false);
	choosing = $state(false);
	display = $state<MediaStream>();
	play_blocked = $state(false);

	#lifetime = new AbortController();
	#peer?: RTCPeerConnection;
	#events?: RTCDataChannel;
	#video?: RTCRtpTransceiver;
	#microphone?: MediaStream;
	#audio: HTMLAudioElement;
	#ending?: number;
	#access = $state<AbortController>();
	#control = $state<string>();
	mode = $derived(
		this.#control
			? 'Control enabled'
			: this.#access
				? 'Requesting control'
				: 'View only',
	);

	constructor(audio: HTMLAudioElement) {
		this.#audio = audio;
	}

	async start(token: string) {
		const { signal } = this.#lifetime;
		const headers = { Authorization: `Bearer ${token}` };
		let failure = 'Could not reach Svarness. Open a new Live link.';

		try {
			const host = await fetch('/events', { headers, signal });

			if (!host.ok || !host.body) return this.close(failure);

			const { receive, reply } = create_delegation({
				token,
				control: () => this.#control,
				signal,
				send: (event) => this.#send(event),
				status: (message) => {
					if (!signal.aborted) this.agent = message;
				},
			});

			void this.#watch(host.body, reply);
			failure = 'Allow microphone access to start a call.';

			const mic = await navigator.mediaDevices.getUserMedia({
				audio: true,
			});

			if (signal.aborted) return stop(mic);
			this.#microphone = mic;
			const [track] = mic.getAudioTracks();
			track.onended = () => this.close('Microphone disconnected.');

			failure =
				'Could not connect to GPT-Live. Try starting a new call.';
			const peer = (this.#peer = new RTCPeerConnection());
			const lost = () => this.close('Connection to GPT-Live lost.');
			peer.onconnectionstatechange = () => {
				if (
					peer.connectionState === 'failed' ||
					peer.connectionState === 'closed'
				)
					lost();
			};

			peer.ontrack = ({ track }) => {
				if (signal.aborted || track.kind !== 'audio') return;
				this.#audio.srcObject = new MediaStream([track]);
				void this.#audio.play().catch(() => {
					if (!signal.aborted) this.play_blocked = true;
				});
			};

			peer.addTrack(track, mic);
			this.#video = peer.addTransceiver('video', {
				direction: 'sendonly',
			});

			const events = (this.#events =
				peer.createDataChannel('oai-events'));

			events.onclose = events.onerror = lost;
			events.onmessage = ({ data }) => {
				try {
					const event = parse_event(data);

					if (!event) return;
					receive(event);
					this.#receive(event);
				} catch {
					this.close('Could not process a GPT-Live event.');
				}
			};

			await peer.setLocalDescription(await peer.createOffer());
			signal.throwIfAborted();
			await gather_ice(peer, signal);
			const sdp = peer.localDescription?.sdp;

			if (!sdp) return this.close(failure);

			const response = await fetch('/session', {
				method: 'POST',
				headers: { ...headers, 'Content-Type': 'application/json' },
				body: JSON.stringify({ sdp }),
				signal,
			});

			const result = v.parse(session_schema, await response.json());

			if (!response.ok || !result.sdp)
				return this.close(result.error ?? failure);

			await peer.setRemoteDescription({
				type: 'answer',
				sdp: result.sdp,
			});
		} catch {
			if (!signal.aborted) this.close(failure);
		}
	}

	async #watch(
		body: ReadableStream<Uint8Array>,
		reply: (event: SessionReply) => void,
	) {
		try {
			await read_replies(body, this.#lifetime.signal, reply);
		} catch {
			// EOF and a broken connection both mean the host is gone.
		}

		if (!this.#lifetime.signal.aborted)
			this.close('Svarness disconnected.');
	}

	#send(event: ClientEvent) {
		if (this.#lifetime.signal.aborted) return;

		try {
			if (this.#events?.readyState !== 'open')
				return this.close('Connection lost.');
			this.#events.send(JSON.stringify(event));
		} catch {
			this.close('Could not send to GPT-Live.');
		}
	}

	#receive(event: LiveEvent) {
		if (event.type === 'session.closed') return this.close();

		if (this.#lifetime.signal.aborted) return;

		switch (event.type) {
			case 'session.started':
				this.phase = 'Live';
				this.can_share =
					this.#video?.currentDirection === 'sendonly' &&
					'getDisplayMedia' in navigator.mediaDevices;
				break;
			case 'session.input_transcript.delta':
			case 'session.output_transcript.delta':
				append_speech(this.lines, event);
				break;
			case 'session.input_audio.muted':
			case 'session.input_audio.unmuted':
				if (event.client_event_id !== this.mute_request) return;
				this.mute_request = '';
				this.muted = event.type === 'session.input_audio.muted';
				this.#microphone!.getAudioTracks()[0].enabled = !this.muted;
				break;
			case 'error': {
				if (this.phase === 'Connecting')
					return this.close('GPT-Live could not start.');

				if (
					this.mute_request &&
					event.error?.client_event_id === this.mute_request
				) {
					this.mute_request = '';
					this.muted = true;
					this.notice =
						'Microphone muted locally. GPT-Live rejected the change.';
				} else
					this.notice =
						'GPT-Live reported an error. The call is still open.';
			}
		}
	}

	toggle_mute() {
		this.notice = '';
		this.mute_request = crypto.randomUUID();
		// Silence capture immediately, but wait for confirmation before resuming.
		this.#microphone!.getAudioTracks()[0].enabled = false;
		this.#send({
			type: this.muted
				? 'session.input_audio.unmute'
				: 'session.input_audio.mute',
			event_id: this.mute_request,
		});
	}

	view_only() {
		this.#access?.abort();
		this.#access = undefined;
		this.#control = undefined;
	}

	async allow_control(token: string) {
		if (!this.display || this.#access) return;
		const access = new AbortController();
		this.#access = access;
		this.notice = '';

		try {
			const response = await fetch('/control', {
				method: 'POST',
				headers: { Authorization: 'Bearer ' + token },
				signal: access.signal,
			});

			if (!response.ok) {
				const result = v.parse(session_schema, await response.json());
				throw new Error(
					result.error ?? 'Desktop control unavailable.',
				);
			}

			access.signal.throwIfAborted();
			this.#control = response.headers.get('X-Control') ?? undefined;
			await response.text();

			if (!access.signal.aborted)
				this.notice = 'Desktop control ended.';
		} catch (error) {
			if (!access.signal.aborted)
				this.notice =
					error instanceof Error ? error.message : String(error);
		} finally {
			if (this.#access === access) this.view_only();
		}
	}

	async toggle_display() {
		const video = this.#video;

		if (!video || this.choosing) return;
		const { signal } = this.#lifetime;
		this.choosing = true;
		this.notice = '';

		try {
			if (this.display) {
				this.view_only();
				stop(this.display);
				this.display = undefined;
				await video.sender.replaceTrack(null);
			} else {
				const stream = await navigator.mediaDevices.getDisplayMedia({
					video: true,
					audio: false,
				});

				if (signal.aborted) return stop(stream);
				this.display = stream;
				const [track] = stream.getVideoTracks();
				await video.sender.replaceTrack(track);

				if (signal.aborted) return;
				track.onended = () => void this.toggle_display();

				if (track.readyState === 'ended') {
					this.choosing = false;

					return void this.toggle_display();
				}
			}

			this.#send({
				type: 'session.thinking.append',
				event_id: crypto.randomUUID(),
				delegation_id: null,
				content: this.display
					? 'The caller is sharing their display.'
					: 'Display sharing stopped. Earlier views are history.',
			});
		} catch {
			stop(this.display);
			this.display = undefined;

			if (!signal.aborted)
				this.notice = 'Display not shared. You can keep talking.';
		} finally {
			this.choosing = false;
		}
	}

	#stop_media() {
		this.view_only();
		this.#lifetime.abort();
		stop(this.#microphone);
		stop(this.display);
		this.display = undefined;
		this.#audio.srcObject = null;
		this.play_blocked = false;
		this.agent = '';
	}

	end() {
		if (this.phase !== 'Live') return this.close();
		this.#send({ type: 'session.close' });

		if (this.#lifetime.signal.aborted) return;
		this.phase = 'Ending';
		this.#stop_media();
		// Let the final session.closed event drain without keeping capture open.
		this.#ending = window.setTimeout(
			() => this.close('Call ended without confirmation.'),
			15_000,
		);
	}

	close(message = '') {
		if (this.phase === 'Ended') return;
		this.phase = 'Ended';
		this.notice = message;
		window.clearTimeout(this.#ending);
		this.#stop_media();
		this.#events?.close();
		this.#peer?.close();
	}
}
