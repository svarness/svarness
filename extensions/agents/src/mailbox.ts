import type {
	ConversationScope,
	Mail,
	MailKind,
	MailOutcome,
} from 'svarness';

export function notify_coordinator(
	team: {
		system: string;
		post(from: string, post: { kind: MailKind; text: string }): Mail;
	},
	text: string,
) {
	return team.post(team.system, { kind: 'result', text });
}

export class Mailbox {
	messages: Mail[];
	#next = 1;
	#history?: ConversationScope['mail_history'];

	constructor(history?: ConversationScope['mail_history']) {
		this.#history = history;
		this.messages = history?.load() ?? [];

		for (const mail of this.messages) {
			this.#next = Math.max(this.#next, Number(mail.id.slice(1)) + 1);

			for (const delivery of mail.deliveries)
				if (delivery.outcome === 'queued')
					delivery.outcome = 'unconfirmed';
		}
	}

	post(mail: Omit<Mail, 'id' | 'time' | 'deliveries'>): Mail {
		const posted: Mail = {
			...mail,
			deliveries: [],
			id: `m${this.#next++}`,
			time: Date.now(),
		};

		this.messages = [...this.messages, posted];

		return posted;
	}

	receipt(mail: Mail, recipient: string) {
		return (outcome: MailOutcome) => {
			const current = mail.deliveries.find(
				(d) => d.recipient === recipient,
			);

			if (current?.outcome === outcome) return;

			const delivery = current ?? { recipient, outcome };

			if (current) current.outcome = outcome;
			else mail.deliveries.push(delivery);
			this.messages = [...this.messages];
			this.#history?.save(mail, delivery);
		};
	}

	get(id: string) {
		return this.messages.find((mail) => mail.id === id.trim());
	}
}
