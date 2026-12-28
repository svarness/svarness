import type { ViewAction, ViewNode } from 'svarness';
import type { RoomRecord } from '../types.ts';

export type Tone = Extract<ViewNode, { type: 'text' }>['tone'];

export const text = (
	content: string,
	tone: Tone = 'text',
	bold = false,
): ViewNode => ({ type: 'text', content, tone, bold });

export const button = (
	id: string,
	label: string,
	on_press: ViewAction,
	selected = false,
): ViewNode => ({ type: 'button', id, label, on_press, selected });

export const heading = (label: string) => text(label, 'accent', true);

export const clock = (time: number) =>
	new Date(time).toTimeString().slice(0, 5);

export function fit(label: string, width: number) {
	const chars = Array.from(label);

	return chars.length <= width
		? label
		: chars.slice(0, Math.max(1, width - 1)).join('') + '…';
}

// Display names never replace the alias used for delivery.
export function display_name(alias: string) {
	const words = alias.split(/[-_]+/).filter(Boolean);
	const name = words.length > 2 ? words.at(-1)! : alias;

	return name.charAt(0).toUpperCase() + name.slice(1);
}

export function room_names(room: RoomRecord, coordinator?: string) {
	const label = (member: RoomRecord['members'][number]) => {
		if (member.id !== room.coordinator)
			return display_name(member.alias);
		const title = coordinator || member.name;

		return title && title !== 'Untitled'
			? display_name(title)
			: 'Session';
	};

	const groups = Map.groupBy(room.members, (m) =>
		label(m).toLowerCase(),
	);

	const names = new Map<string, string>();

	for (const group of groups.values()) {
		for (const member of group) {
			const { id, alias } = member;
			const name = label(member);
			names.set(
				id,
				group.length > 1 || name === 'You' ? '@' + alias : name,
			);
		}
	}

	return names;
}
