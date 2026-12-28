import type { ExtensionContext } from 'svarness';

export const sample_rate = 16_000;

export type Transcript = {
	text: string;
	final: boolean;
};

type SpeechConfig = {
	endpoint: string;
	model: string;
	key?: string;
};

export type SpeechHandlers = {
	transcript(t: Transcript): void;
	error(message: string): void;
};

export type SpeechSession = {
	send(pcm: Uint8Array<ArrayBuffer>): void;
	finish(): Promise<void>;
	cancel(): void;
};

export type Attachments = NonNullable<
	ExtensionContext['attachments']
>;

export type NativeProvider = {
	id: string;
	name: string;
	mode: 'native';
	example: string;
	supports(target?: Attachments): target is Attachments;
	open(target: Attachments): SpeechSession;
};

export type TalkProvider = SpeechProvider | NativeProvider;

export type SpeechProvider = {
	mode: 'dictation';
	id: string;
	name: string;
	streams: boolean;
	key: 'required' | 'optional';
	defaults: { endpoint: string; model: string };
	env_keys(endpoint: string): readonly string[];
	open(config: SpeechConfig, on: SpeechHandlers): SpeechSession;
};

export function destination(endpoint: string) {
	try {
		return new URL(endpoint).host || endpoint;
	} catch {
		return endpoint;
	}
}

export function is_local(endpoint: string) {
	try {
		const host = new URL(endpoint).hostname;

		return (
			host === 'localhost' ||
			host === '[::1]' ||
			/^127(?:\.\d{1,3}){3}$/.test(host)
		);
	} catch {
		return false;
	}
}
