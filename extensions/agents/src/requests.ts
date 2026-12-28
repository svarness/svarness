import type {
	ExtensionDelivery,
	ExtensionReplyPart,
	Mail,
	MessageDisplay,
} from 'svarness';
import type { Agent } from './agent.ts';

/** A request owns one whole turn. Its route never comes from message text. */
export type AgentRequest = {
	display?: MessageDisplay;
	input: () => string | undefined;
	reply(text: string, parts?: readonly ExtensionReplyPart[]): void;
	receipt: ExtensionDelivery;
};

// A child batches queued inputs and accepts steering while running. Never
// mix a private assignment or another destination into a routed answer.
export class Requests {
	readonly #pending: AgentRequest[] = [];
	readonly #private: {
		text: string;
		mail: Mail;
		receipt: ExtensionDelivery;
	}[] = [];
	#active?: AgentRequest;

	get waiting() {
		return this.#pending.length > 0;
	}

	add(request: AgentRequest) {
		this.#pending.push(request);
	}

	defer(text: string, mail: Mail, receipt: ExtensionDelivery) {
		if (!this.#active) return false;
		this.#private.push({ text, mail, receipt });
		receipt('queued');

		return true;
	}

	start(agent: Agent) {
		while (this.waiting) {
			const request = this.#pending.shift()!;
			const input = this.#call(request.input);

			if (
				input &&
				agent.deliver(input, undefined, undefined, request.display)
			) {
				this.#active = request;
				this.#call(() => request.receipt('steer'));

				return;
			}

			this.#call(() => request.receipt('failed'));
		}
	}

	finish(agent: Agent) {
		const request = this.#active;

		if (!request) return false;
		this.#active = undefined;
		const { text, parts } = agent.child.report;
		const answer = text.trim();

		if (agent.accepts_messages && (answer || parts?.length))
			this.#call(() => request.reply(answer, parts));

		for (const { text, mail, receipt } of this.#private.splice(0))
			if (!agent.deliver(text, mail, receipt)) receipt('failed');

		return true;
	}

	// A provider failure must not strand private mail or stop the shared scheduler.
	#call<T>(callback: () => T) {
		try {
			return callback();
		} catch (error) {
			console.error('Agent request failed:', error);
		}
	}

	close() {
		for (const request of this.#pending.splice(0))
			this.#call(() => request.receipt('failed'));

		for (const item of this.#private.splice(0))
			item.receipt('failed');
	}
}
