import { createDelegation } from './delegation.ts';
import { appendSpeech, type Caption } from './transcript.ts';

type LiveEvent = Record<string, unknown>;

function stop(stream?: MediaStream) {
	stream?.getTracks().forEach((track) => track.stop());
}

async function gatherIce(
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
	muteRequest = $state('');
	canShare = $state(false);
	choosing = $state(false);
	display = $state<MediaStream>();
	playBlocked = $state(false);

	#lifetime = new AbortController();
	#peer?: RTCPeerConnection;
	#events?: RTCDataChannel;
	#video?: RTCRtpTransceiver;
	#microphone?: MediaStream;
	#audio: HTMLAudioElement;
	#timeout?: number;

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
			void this.#watch(host.body);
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
			this.#timeout = window.setTimeout(
				() => this.close('Connection timed out.'),
				30_000,
			);
			const peer = (this.#peer = new RTCPeerConnection());
			const lost = () => this.close('Connection to GPT-Live lost.');
			peer.onconnectionstatechange = () => {
				if (
					['failed', 'disconnected', 'closed'].includes(
						peer.connectionState,
					)
				)
					lost();
			};
			peer.ontrack = ({ track }) => {
				if (signal.aborted || track.kind !== 'audio') return;
				this.#audio.srcObject = new MediaStream([track]);
				void this.#audio.play().catch(() => {
					if (!signal.aborted) this.playBlocked = true;
				});
			};
			peer.addTrack(track, mic);
			this.#video = peer.addTransceiver('video', {
				direction: 'sendonly',
			});
			const events = (this.#events =
				peer.createDataChannel('oai-events'));
			const delegate = createDelegation({
				token,
				signal,
				send: (event) => this.#send(event),
				status: (message) => {
					if (!signal.aborted) this.agent = message;
				},
			});
			events.onclose = events.onerror = lost;
			events.onmessage = ({ data }) => {
				try {
					const event: LiveEvent = JSON.parse(data);
					delegate(event);
					this.#receive(event);
				} catch {
					this.close('Could not process a GPT-Live event.');
				}
			};

			await peer.setLocalDescription(await peer.createOffer());
			signal.throwIfAborted();
			await gatherIce(peer, signal);
			const sdp = peer.localDescription?.sdp;
			if (!sdp) return this.close(failure);
			const response = await fetch('/session', {
				method: 'POST',
				headers: { ...headers, 'Content-Type': 'application/json' },
				body: JSON.stringify({ sdp }),
				signal,
			});
			const result = await response.json();
			if (!response.ok || !result.sdp) {
				return this.close(
					typeof result.error === 'string' ? result.error : failure,
				);
			}
			await peer.setRemoteDescription({
				type: 'answer',
				sdp: result.sdp,
			});
		} catch {
			if (!signal.aborted) this.close(failure);
		}
	}

	async #watch(body: ReadableStream<Uint8Array>) {
		// The stream is a lifetime signal, not a source of Live events.
		try {
			await body.pipeTo(new WritableStream(), {
				signal: this.#lifetime.signal,
			});
		} catch {
			// EOF and a broken connection both mean the host is gone.
		}
		if (!this.#lifetime.signal.aborted)
			this.close('Svarness disconnected.');
	}

	#send(event: LiveEvent) {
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
				window.clearTimeout(this.#timeout);
				this.phase = 'Live';
				this.canShare =
					this.#video?.currentDirection === 'sendonly' &&
					typeof navigator.mediaDevices.getDisplayMedia ===
						'function';
				break;
			case 'session.input_transcript.delta':
				appendSpeech(this.lines, 'You', event);
				break;
			case 'session.output_transcript.delta':
				appendSpeech(this.lines, 'GPT-Live', event);
				break;
			case 'session.input_audio.muted':
			case 'session.input_audio.unmuted':
				if (event.client_event_id !== this.muteRequest) return;
				this.muteRequest = '';
				this.muted = event.type === 'session.input_audio.muted';
				this.#microphone!.getAudioTracks()[0].enabled = !this.muted;
				break;
			case 'error': {
				if (this.phase === 'Connecting')
					return this.close('GPT-Live could not start.');
				const error = event.error as LiveEvent | undefined;
				if (
					this.muteRequest &&
					error?.client_event_id === this.muteRequest
				) {
					this.muteRequest = '';
					this.muted = true;
					this.notice =
						'Microphone muted locally. GPT-Live rejected the change.';
				} else
					this.notice =
						'GPT-Live reported an error. The call is still open.';
			}
		}
	}

	toggleMute() {
		this.notice = '';
		this.muteRequest = crypto.randomUUID();
		// Silence capture immediately, but wait for confirmation before resuming.
		this.#microphone!.getAudioTracks()[0].enabled = false;
		this.#send({
			type: this.muted
				? 'session.input_audio.unmute'
				: 'session.input_audio.mute',
			event_id: this.muteRequest,
		});
	}

	async toggleDisplay() {
		const video = this.#video;
		if (!video || this.choosing) return;
		const { signal } = this.#lifetime;
		this.choosing = true;
		this.notice = '';
		try {
			if (this.display) {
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
				track.onended = () => void this.toggleDisplay();
				if (track.readyState === 'ended') {
					this.choosing = false;
					return void this.toggleDisplay();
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

	#stopMedia() {
		this.#lifetime.abort();
		stop(this.#microphone);
		stop(this.display);
		this.display = undefined;
		this.#audio.srcObject = null;
		this.playBlocked = false;
		this.agent = '';
	}

	end() {
		if (this.phase !== 'Live') return this.close();
		this.#send({ type: 'session.close' });
		if (this.#lifetime.signal.aborted) return;
		this.phase = 'Ending';
		this.#stopMedia();
		// Let the final session.closed event drain without keeping capture open.
		this.#timeout = window.setTimeout(
			() => this.close('Call ended without confirmation.'),
			15_000,
		);
	}

	close(message = '') {
		if (this.phase === 'Ended') return;
		this.phase = 'Ended';
		this.notice = message;
		window.clearTimeout(this.#timeout);
		this.#stopMedia();
		this.#events?.close();
		this.#peer?.close();
	}
}
