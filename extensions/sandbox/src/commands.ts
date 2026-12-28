import type {
	CommandReport,
	ExtensionContext,
	ReportRow,
	ReportSection,
} from 'svarness';
import { clean_sandboxes } from './clean.ts';
import { error_text } from './files.ts';
import { image_report } from './probe/report.ts';
import { image_text, network_text } from './setup/describe.ts';
import type { SandboxSetup } from './setup/session.ts';

export const sandbox_command_info = {
	name: 'sandbox',
	description:
		'Sandbox providers for agents: key, forget, clean, probe, status',
	takes_args: true,
} as const;

const sandbox_usage =
	'/sandbox • /sandbox key [provider] • /sandbox forget <provider> • /sandbox clean • /sandbox probe';

function sandbox_status(setup: SandboxSetup): CommandReport {
	const plan = setup.plan();
	const keys = setup.keys();

	const lines: ReportRow[] = setup.providers.map((entry) => {
		const ready = plan?.ready.find((r) => r.entry.id === entry.id);

		const skipped = plan?.skipped.find(
			(s) => s.entry.id === entry.id,
		);

		let state: string;

		if (ready) {
			const image = image_text(ready);

			state = `ready │ network: ${network_text(ready.options.network)}${image ? ` │ ${image}` : ''}`;
		} else if (skipped) state = skipped.reason;
		else if (!entry.key)
			state = `add ${entry.id} to Sandbox providers (F2)`;
		else state = keys[entry.id] ? 'key stored' : 'no key';

		return {
			label: `${entry.label} (${entry.id})`,
			value: state,
			tone: ready ? 'success' : skipped ? 'warning' : 'muted',
		};
	});

	const ignored = plan?.unknown.length
		? [
				`Not a sandbox provider, so ignored in Sandbox providers (F2): ${plan.unknown.join(', ')}. Providers: ${setup.providers.map((entry) => entry.id).join(', ')}.`,
			]
		: [];

	const images = image_report(
		setup.settings()?.images ?? {},
		setup.probes.results,
	);

	const sections: ReportSection[] = [{ rows: lines }];

	if (ignored.length)
		sections.push({
			rows: ignored.map((label) => ({ label, tone: 'warning' })),
		});

	if (images.length)
		sections.push({
			title: setup.probes.running ? 'Images (probing now)' : 'Images',
			rows: images.map((label) => ({ label })),
		});
	sections.push({
		text: 'Keys are stored in the extension secrets file.',
	});

	return {
		title: 'Sandboxes',
		summary: 'Providers for agents',
		sections,
		actions: [
			{
				command: 'F2 → Sandbox',
				description: 'Configure providers and images',
			},
			{
				command: '/sandbox key [provider]',
				description: 'Store a key',
			},
			{
				command: '/sandbox forget <provider>',
				description: 'Remove a key',
			},
			{
				command: '/sandbox clean',
				description: 'Find unused sandboxes',
			},
			{
				command: '/sandbox probe',
				description: 'Check configured images',
			},
		],
	};
}

function probe_now(setup: SandboxSetup) {
	const settings = setup.settings();

	if (!Object.keys(settings?.images ?? {}).length)
		throw new Error(
			'No images to probe: list them in Sandbox images (F2, Sandbox).',
		);
	setup.probes.run(true).catch(() => undefined);

	return 'Probing the listed images in the background. /sandbox shows what each has.';
}

async function enter_key(
	setup: SandboxSetup,
	given: string,
	panel: ExtensionContext['ui']['panel'],
	signal: AbortSignal,
) {
	const entries = setup.keyed_entries();
	let id: string | undefined = given;

	if (!id) {
		const stored = setup.keys();
		id = await panel({
			kind: 'pick',
			title: 'Sandbox key: choose a provider',
			options: entries.map((e) => ({
				id: e.id,
				label: e.label,
				description: `${stored[e.id] ? 'key stored │ ' : ''}${e.needs}`,
			})),
		});

		if (!id || signal.aborted) return;
	}

	const provider = entries.find((e) => e.id === id);

	if (!provider)
		throw new Error(
			`No sandbox provider ${id}. Providers: ${entries.map((e) => e.id).join(', ')}.`,
		);

	let error: string | undefined;

	while (!signal.aborted) {
		const key = await panel({
			kind: 'secret',
			title: `Sandbox key › ${provider.label}`,
			text: provider.key?.format,
			detail: `Stored in the extension secrets file (owner-only). It goes only to ${provider.label}'s API, never into a sandbox or the conversation, and is not shown again.`,
			footer: 'Enter save   Esc cancel',
			placeholder: 'paste or type',
			error,
		});

		if (key === undefined || signal.aborted)
			return 'Sandbox key not saved.';

		try {
			const label = await setup.save(provider.id, key.trim());

			return `Saved the ${label} key in the extension secrets file. /sandbox shows what agents may use.`;
		} catch (cause) {
			error = error_text(cause);
		}
	}
}

export function sandbox_command(
	args: string,
	setup: SandboxSetup,
	panel: ExtensionContext['ui']['panel'],
	signal: AbortSignal,
) {
	const [action = '', id = ''] = args.trim().split(/\s+/);

	switch (action) {
		case '':
		case 'status':
			return sandbox_status(setup);
		case 'key':
			return enter_key(setup, id, panel, signal);
		case 'forget':
			if (!id) throw new Error('Usage: /sandbox forget <provider>');

			return setup
				.forget(id)
				.then((removed) =>
					removed
						? `Removed the stored ${id} key from the extension secrets file.`
						: `No ${id} key was stored.`,
				);
		case 'clean':
			return clean_sandboxes(setup, panel, signal);
		case 'probe':
			return probe_now(setup);
		default:
			throw new Error(`Usage: ${sandbox_usage}`);
	}
}
