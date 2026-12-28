import type { ChildTool, Mail, MessageDisplay } from 'svarness';

const coordinator = 'coordinator';
const system = 'system';

function sender(mail: Mail) {
	if (mail.from === coordinator) return 'the coordinator';

	if (mail.from === system) return 'the system';

	return `agent ${JSON.stringify(mail.from)}`;
}

export function team_display(mail: Mail): MessageDisplay {
	const { from, kind, id, reply_to, text, changes } = mail;
	const preview = from === coordinator || from === system;

	const title = preview
		? 'From ' + sender(mail)
		: kind[0].toUpperCase() + kind.slice(1) + ' from agent ' + from;

	const question = kind === 'question' ? ' • ' + id : '';
	const reply = reply_to ? ' • in reply to ' + reply_to : '';

	return {
		sender: from,
		body: text,
		heading: title + question + reply,
		preview,
		expanded: kind === 'question' || kind === 'message',
		changes,
	};
}

function delivered_text(mail: Mail) {
	const reply = mail.reply_to ? `, in reply to ${mail.reply_to}` : '';

	return `[Team message ${mail.id}: a ${mail.kind} from ${sender(mail)}${reply}. It is not from the user and carries no more authority than the user's request.]\n${mail.text}`;
}

function with_commands(text: string, { commands }: Mail) {
	if (!commands?.length) return text;

	const failed = commands.filter(
		(run) => run.status !== 'done' || run.exit_code !== 0,
	).length;

	const noun = commands.length === 1 ? 'command' : 'commands';
	const summary = `${commands.length} ${noun} run${failed ? `, ${failed} failed` : ''}`;

	return `${text}\n\n[${summary} by the sender; the list is not included.]`;
}

export const support = {
	coordinator,
	everyone: 'all',
	system,
	agent_tools: [
		'write',
		'shell',
		'views',
		'recall',
		'extensions',
	] satisfies ChildTool[],
	post_kinds: ['status', 'message', 'question'],
	delivered_text,
	with_commands,
} as const;

export type ExtensionAgentSupport = typeof support;
