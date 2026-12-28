import type {
	ExtensionInput,
	ExtensionSetting,
	HarnessApi,
} from 'svarness';
import type { SandboxSettingsText } from '../contracts.ts';
import { error_text } from '../files.ts';
import {
	probe_schedules,
	type ProbeSchedule,
} from '../probe/results.ts';
import { parse_sandbox_images, sizes } from './settings.ts';

export type PreferenceApi = Pick<
	HarnessApi,
	'register_settings_group' | 'invalidate'
> & {
	register_setting(
		field: ExtensionSetting | ExtensionInput<string>,
	): () => string;
};

const group = 'sandbox';
const provider_default = 'Provider default';

const probe_labels: Record<ProbeSchedule, string> = {
	off: 'Off',
	change: 'On change',
	daily: 'Daily',
	weekly: 'Weekly',
};

function validate_images(text: string) {
	try {
		parse_sandbox_images(text);
	} catch (error) {
		return error_text(error);
	}
}

function register_fields(api: PreferenceApi) {
	const providers = api.register_setting({
		group,
		key: 'sandbox_providers',
		label: 'Sandbox providers',
		hint: 'Provider IDs for agent workspaces, separated by commas.',
		kind: 'text',
		placeholder: 'all with a key',
		default: '',
	});

	const images = api.register_setting({
		group,
		key: 'sandbox_images',
		label: 'Sandbox images',
		hint: 'Images or snapshots as provider=name, separated by commas. Repeat the provider for multiple images.',
		kind: 'text',
		placeholder: 'none',
		default: '',
		validate: validate_images,
	});

	const size = api.register_setting({
		group,
		key: 'sandbox_size',
		label: 'Sandbox size',
		hint: 'CPUs and memory for providers that take a size.',
		default: 'default',
		options: sizes.map((value) => ({
			value,
			label:
				value === 'default'
					? provider_default
					: `${value} CPU${value === '1' ? '' : 's'}, ${Number(value) * 2} GiB`,
		})),
	});

	const network = api.register_setting({
		group,
		key: 'sandbox_network',
		label: 'Sandbox network',
		hint: 'What a sandboxed agent may reach. A provider that cannot keep this setting is not offered.',
		default: 'open',
		options: [
			{ value: 'open', label: 'Open' },
			{ value: 'none', label: 'None' },
			{ value: 'allow', label: 'Allowed sites' },
		],
	});

	const sites = api.register_setting({
		group,
		key: 'sandbox_sites',
		label: 'Sandbox sites',
		hint: 'With Allowed sites: comma-separated domains (*.npmjs.org, github.com). Empty is none.',
		kind: 'text',
		placeholder: 'none',
		default: '',
	});

	const { limit, life, probe } = register_limits(api);

	return (): SandboxSettingsText => ({
		providers: providers(),
		images: images(),
		size: size(),
		network: network(),
		sites: sites(),
		limit: limit(),
		life: life(),
		probe: probe(),
	});
}

function register_limits(api: PreferenceApi) {
	const limit = api.register_setting({
		group,
		key: 'sandbox_limit',
		label: 'Sandboxes at once',
		hint: 'Most sandboxes open across providers. No cap leaves it to Agents at once. Each is billed while it runs.',
		default: 'off',
		options: [
			{ value: 'off', label: 'No cap' },
			...['1', '2', '4', '8'].map((value) => ({
				value,
				label: value === '1' ? '1 sandbox' : value + ' sandboxes',
			})),
		],
	});

	const life = api.register_setting({
		group,
		key: 'sandbox_life',
		label: 'Sandbox longest life',
		hint: 'Stop a sandbox this long after it opens, whatever its agent is doing.',
		default: 'provider',
		options: [
			{ value: 'provider', label: provider_default },
			{ value: '1', label: '1 hour' },
			{ value: '4', label: '4 hours' },
			{ value: '24', label: '24 hours' },
		],
	});

	const probe = api.register_setting({
		group,
		key: 'sandbox_probe',
		label: 'Sandbox probe',
		hint: 'Probes open a billed sandbox per image. On change checks new images and changed provider keys. Off uses unprobed images.',
		default: 'change',
		options: probe_schedules.map((value) => ({
			value,
			label: probe_labels[value],
		})),
	});

	return { limit, life, probe };
}

export function register_preferences(
	api: PreferenceApi,
	report: () => readonly string[],
	probe: () => void,
) {
	const settings = register_fields(api);

	const files = api.register_setting({
		group,
		key: 'sandbox_user_files',
		label: 'Sandbox user files',
		hint: 'On sends skills and instructions outside the repository to the provider, including any secrets in them. Off copies only the repository.',
		default: 'off',
		options: [
			{ value: 'on', label: 'On' },
			{ value: 'off', label: 'Off' },
		],
	});

	const prompt = api.register_setting({
		group,
		key: 'sandbox_prompt',
		label: 'Left-over sandbox prompt',
		hint: 'Show the clean-up panel at startup. Left-over sandboxes can keep running and accruing charges.',
		default: 'on',
		options: [
			{ value: 'on', label: 'Prompt' },
			{ value: 'off', label: 'Do not prompt' },
		],
	});

	let refresh: (() => void) | undefined;

	api.register_settings_group({
		key: group,
		label: 'Sandbox',
		hint: 'Providers, images, resources, network, probes and recovery.',
		empty: 'No sandbox settings.',
		subscribe(publish) {
			refresh = () => publish([], report());
			refresh();

			return () => {
				refresh = undefined;
			};
		},
		on_change(key) {
			api.invalidate();

			if (
				key === 'sandbox_providers' ||
				key === 'sandbox_images' ||
				key === 'sandbox_probe'
			) {
				if (settings().probe === 'off') refresh?.();
				else probe();
			}
		},
	});

	return {
		settings,
		user_files: () => files() === 'on',
		prompt: () => prompt() === 'on',
		changed: () => refresh?.(),
	};
}
