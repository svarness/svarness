import type {
	CommandReport,
	ExtensionContext,
	ReportSection,
} from 'svarness';
import { error_text } from './config.ts';
import { McpSignInCancelledError } from './oauth/index.ts';
import { tool_count } from './servers.ts';
import type { McpSession, ServerStatus } from './session.ts';

type McpSlot = {
	session: McpSession;
	open_url(url: string): Promise<boolean>;
};

export const mcp_command_info = {
	name: 'mcp',
	description:
		'MCP servers: list, reconnect, enable, disable, login, logout',
	takes_args: true,
} as const;

const mcp_usage =
	'/mcp • /mcp reconnect|enable|disable|login|logout <server>';

const detail_of = (s: ServerStatus) => {
	if (s.state === 'connected' || s.state === 'cached')
		return `, ${tool_count(s.tools)}`;

	if (s.state === 'sign-in') return `: /mcp login ${s.name}`;

	return s.state === 'failed' ? `: ${s.error}` : '';
};

const server_line = (s: ServerStatus, label: string = s.source) =>
	`- ${s.name} (${label}): ${s.state === 'sign-in' ? 'needs sign-in' : s.state}${detail_of(s)}`;

function mcp_report(session: McpSession): CommandReport {
	const servers = session.status();
	const sections: ReportSection[] = [];

	if (servers.length)
		sections.push({
			rows: servers.map((s) => ({
				label: s.name,
				value:
					(s.state === 'sign-in' ? 'needs sign-in' : s.state) +
					detail_of(s),
				tone:
					s.state === 'connected' || s.state === 'cached'
						? 'success'
						: s.state === 'failed'
							? 'danger'
							: s.state === 'disabled'
								? 'muted'
								: 'warning',
				detail: s.source + ' • ' + s.exposure,
			})),
		});

	if (session.problems.length)
		sections.push({
			title: 'Skipped',
			rows: session.problems.map((label) => ({
				label,
				tone: 'warning',
			})),
		});

	if (!sections.length)
		sections.push({
			text: 'No MCP servers configured. See docs/mcp.md.',
		});

	return {
		title: 'MCP servers',
		summary:
			servers.filter((s) => s.state === 'connected').length +
			' of ' +
			servers.length +
			' connected',
		sections,
		actions: [
			{
				command: '/mcp reconnect|enable|disable',
				description: '<server>',
			},
			{ command: '/mcp login|logout', description: '<server>' },
		],
	};
}

const server_now = (session: McpSession, name: string) =>
	server_line(session.status().find((s) => s.name === name)!).slice(
		2,
	);

async function login(
	slot: McpSlot,
	name: string,
	panel: ExtensionContext['ui']['panel'],
	signal: AbortSignal,
) {
	const { session } = slot;
	session.check_sign_in(name);
	const title = `MCP sign-in › ${name}`;
	const finding = new AbortController();
	const cancel = new AbortController();
	const stopped = AbortSignal.any([signal, cancel.signal]);
	let page = '';

	void panel(
		{
			kind: 'busy',
			title,
			text: 'Finding the sign-in page…',
			footer: 'Esc cancel',
		},
		finding.signal,
	).then(() => {
		if (!finding.signal.aborted) cancel.abort();
	});

	try {
		await session.sign_in(name, {
			signal: stopped,
			open(url) {
				finding.abort();
				page = url;
				void slot.open_url(url);
			},
			paste: (waiting) =>
				panel(
					{
						kind: 'input',
						title,
						text: `Open this page to sign in:\n${page}`,
						detail:
							'If the browser runs on another machine (SSH), paste the address it ends on:',
						placeholder: 'http://127.0.0.1:…/callback?code=…',
						footer: 'Enter submit   Esc cancel',
					},
					waiting,
				),
		});

		return `Signed in. ${server_now(session, name)}. /mcp logout ${name} forgets it.`;
	} catch (error) {
		if (stopped.aborted || error instanceof McpSignInCancelledError)
			return 'Sign-in cancelled.';
		throw new Error(`${name} sign-in failed: ${error_text(error)}`);
	} finally {
		finding.abort();
	}
}

export async function mcp_command(
	args: string,
	slot: McpSlot,
	panel: ExtensionContext['ui']['panel'],
	signal: AbortSignal,
) {
	const { session } = slot;
	const [action = '', name = ''] = args.trim().split(/\s+/);

	if (!action) return mcp_report(session);

	if (!name) throw new Error(`Usage: ${mcp_usage}`);

	switch (action) {
		case 'reconnect':
			await session.reconnect(name);

			return server_now(session, name);
		case 'enable':
		case 'disable': {
			const path = await session.set_enabled(
				name,
				action === 'enable',
			);

			return `${server_now(session, name)}. Saved in ${path}`;
		}

		case 'login':
			return login(slot, name, panel, signal);
		case 'logout':
			return (await session.sign_out(name))
				? `Removed the stored sign-in for ${name}. ${server_now(session, name)}`
				: `No sign-in was stored for ${name}.`;
		default:
			throw new Error(`Usage: ${mcp_usage}`);
	}
}
