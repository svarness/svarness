import type {
	ExtensionCheckedTool,
	ExtensionJsonObject,
	ExtensionToolArguments,
} from 'svarness';
import type { RoomHost, RoomRecord } from '../types.ts';
import type { ActivityReference } from '../worker-activity.ts';

type RoomToolResult =
	| string
	| { room: string }
	| {
			caller: string;
			rooms: Pick<RoomRecord, 'id' | 'name' | 'coordinator'>[];
	  }
	| { version: string; delivery: string };

export type RoomToolDefinition<
	S extends ExtensionJsonObject = ExtensionJsonObject,
> = Omit<ExtensionCheckedTool<S>, 'run'> & {
	run(
		host: RoomHost,
		session: string,
		args: ExtensionToolArguments<S>,
		signal: AbortSignal,
		reference?: ActivityReference,
	): RoomToolResult | Promise<RoomToolResult>;
};

/** Types `run`'s arguments from the tool's own `parameters`. */
export const room_tool = <S extends ExtensionJsonObject>(
	tool: RoomToolDefinition<S>,
): RoomToolDefinition => tool;

export const field = (description: string) =>
	({ type: 'string', description }) as const;

/** A string with at least one character that is not whitespace. */
export const text = { type: 'string', pattern: '\\S' } as const;

export const text_field = (description: string) =>
	({ ...text, description }) as const;

export const room_parameter = field(
	'Full room ID returned by room_plan.',
);

export function member_room(
	host: RoomHost,
	session: string,
	id: string | undefined,
) {
	const room = host.store.list(session).find((r) => r.id === id);

	if (!room)
		throw new Error('Room unavailable. List your rooms again.');

	return room;
}

/** For text the schema cannot require, such as a field one kind of change needs. */
export function required_text(
	value: string | undefined,
	field: string,
) {
	if (!value?.trim()) throw new Error('Provide ' + field + '.');

	return value.trim();
}
