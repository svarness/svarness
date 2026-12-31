import type { Mail, MailKind, MailOutcome } from '@svarness/domain';
import type { Database } from '../db.ts';
import type { Where } from './rows.ts';

export type Delivery = Where & {
	channel: string;
	message_id: string;
	sender: string;
	sender_session_id?: string;
	recipient: string;
	recipient_session_id?: string;
	kind: MailKind;
	reply_to?: string;
	outcome: MailOutcome;
};

type DeliveryRow = Omit<
	Delivery,
	'sender_session_id' | 'recipient_session_id' | 'reply_to'
> & {
	sender_session_id: string | null;
	recipient_session_id: string | null;
	reply_to: string | null;
	created_at: number;
	updated_at: number;
	unanswered: number;
};

export function observe_mail(
	{
		workspace,
		record_delivery,
	}: { workspace: string; record_delivery?: (row: Delivery) => void },
	channel: Delivery['channel'],
	session_of: (name: string) => string | undefined = (id) => id,
) {
	return (
		session_id: string,
		post: Mail | { id: string; sender: string; reply_to?: string },
		recipient: string,
		outcome: MailOutcome,
	) => {
		const sender = 'from' in post ? post.from : post.sender;
		record_delivery?.({
			workspace,
			session_id,
			channel,
			message_id: post.id,
			sender,
			recipient,
			kind: 'kind' in post ? post.kind : 'message',
			reply_to: post.reply_to,
			outcome,
			sender_session_id: session_of(sender),
			recipient_session_id: session_of(recipient),
		});
	};
}

export function delivery_writer(db: Database, now: () => number) {
	const write = db.prepare(`INSERT INTO message_deliveries
		(workspace, session_id, channel, message_id, sender, sender_session_id, recipient,
		recipient_session_id, kind, reply_to, outcome, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (workspace, session_id, channel, message_id, recipient)
		DO UPDATE SET outcome = excluded.outcome, updated_at = excluded.updated_at`);

	return (row: Delivery) => {
		const ts = now();
		write.run(
			row.workspace,
			row.session_id,
			row.channel,
			row.message_id,
			row.sender,
			row.sender_session_id ?? null,
			row.recipient,
			row.recipient_session_id ?? null,
			row.kind,
			row.reply_to ?? null,
			row.outcome,
			ts,
			ts,
		);
	};
}

export function delivery_reader(db: Database, flush: () => void) {
	const outcomes = db.prepare<
		DeliveryRow,
		[string, string]
	>(`SELECT * FROM message_outcomes
		WHERE workspace = ? AND session_id = ? ORDER BY created_at, message_id, recipient`);

	const exchanges = db.prepare<
		{
			channel: Delivery['channel'];
			first: string;
			second: string;
			messages: number;
		},
		[string, string]
	>(`SELECT channel, min(sender, recipient) AS first,
		max(sender, recipient) AS second, count(*) AS messages
		FROM message_deliveries WHERE workspace = ? AND session_id = ?
		AND kind IN ('message', 'question') AND outcome IN ('queued', 'steer', 'inbox')
		GROUP BY channel, first, second ORDER BY messages DESC, channel, first, second`);

	// Compare actual model turns, not one presumed wake-up per message.
	const turns = db.prepare<
		{ model_turns: number },
		{ $workspace: string; $session: string }
	>(`WITH team AS (
			SELECT sender_session_id, recipient_session_id FROM message_deliveries
			WHERE workspace = $workspace AND session_id = $session AND channel = 'team'
		)
		SELECT count(DISTINCT turn_id) AS model_turns
		FROM events WHERE type = 'request' AND workspace = $workspace AND session_id IN (
			SELECT $session UNION SELECT sender_session_id FROM team UNION SELECT recipient_session_id FROM team
		)`);

	return ({ workspace, session_id }: Where) => {
		flush();
		const deliveries = outcomes.all(workspace, session_id);

		return {
			deliveries,
			unanswered: deliveries.filter((d) => d.unanswered).length,
			exchanges: exchanges.all(workspace, session_id),
			model_turns: turns.get({
				$workspace: workspace,
				$session: session_id,
			})!.model_turns,
		};
	};
}
