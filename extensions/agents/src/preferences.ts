import type { ExtensionSetting, HarnessApi } from 'svarness';

const default_agent_limit = 4;

export type AgentPreferences = {
	limit(): number;
	branch_prompt(): boolean;
};

export type PreferenceApi = Pick<
	HarnessApi,
	'register_settings_group'
> & {
	register_setting(setting: ExtensionSetting): () => string;
};

export function register_preferences(
	api: PreferenceApi,
): AgentPreferences {
	const group = 'agents';
	api.register_settings_group({
		key: group,
		label: 'Agents',
		hint: 'Concurrent agents and finished branches.',
		empty: 'No agent settings.',
		subscribe: () => () => {},
	});

	const limit = api.register_setting({
		group,
		key: 'agent_limit',
		label: 'Agents at once',
		hint: 'How many agents run at the same time; the rest wait in a queue. Each running agent makes its own model requests.',
		options: ['1', '2', '4', '8'].map((value) => ({
			value,
			label: value === '1' ? '1 agent' : value + ' agents',
		})),
		default: String(default_agent_limit),
	});

	const branch = api.register_setting({
		group,
		key: 'branch_prompt',
		label: 'Finished branch',
		hint: "When an agent finishes with a branch: open a pull request for it, or ask once whether to merge it when none can be opened. Keep the branch does neither; git branch --list 'agents/*' lists kept branches.",
		options: [
			{ value: 'on', label: 'Pull request, else ask' },
			{ value: 'off', label: 'Keep the branch' },
		],
		default: 'on',
	});

	return {
		limit: () => {
			const slots = Math.floor(Number(limit()));

			return slots >= 1 ? slots : default_agent_limit;
		},
		branch_prompt: () => branch() === 'on',
	};
}
