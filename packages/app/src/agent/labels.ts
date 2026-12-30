import type { AgentUsage } from '@svarness/domain';

type Agent = Pick<AgentUsage, 'id' | 'name' | 'parent'>;

// History already nests siblings. The flat usage report needs their parent paths.
export function agent_labels(agents: readonly Agent[]) {
	const by_id = new Map(agents.map((a) => [a.id, a]));
	const by_name = Map.groupBy(agents, (a) => a.name);

	function label({ id, name, parent }: Agent): string {
		const siblings = by_name
			.get(name)!
			.filter((a) => a.parent === parent);

		if (siblings.length > 1) {
			const short = id.slice(0, 8);

			const clash = siblings.some(
				(a) => a.id !== id && a.id.startsWith(short),
			);

			name += ` (${clash ? id : short})`;
		}

		const lead = parent && by_id.get(parent);

		return lead ? `${label(lead)} › ${name}` : name;
	}

	return label;
}
