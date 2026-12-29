import { mkdtempDisposableSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionJsonObject, ExtensionTool } from 'svarness';
import type { Desktop } from './session.ts';

type ToolSession = {
	request: Desktop['request'];
	stop?: Desktop['stop'];
};

const monitor = {
	type: 'integer',
	minimum: 0,
	description:
		'Index from desktop_monitors. Required if sharing multiple monitors.',
};

const pixel = { type: 'integer', minimum: 0 };
const point = { monitor, x: pixel, y: pixel };

const button = {
	type: 'string',
	enum: ['left', 'middle', 'right'],
	description: 'Defaults to left.',
};

const coordinates =
	'Use original screenshot pixels from the top left of that monitor.';

async function screenshot(
	session: ToolSession,
	args: ExtensionJsonObject,
	signal: AbortSignal,
) {
	using dir = mkdtempDisposableSync(
		join(tmpdir(), 'svarness-desktop-'),
	);

	const path = join(dir.path, 'screen.png');
	await session.request({ ...args, op: 'screenshot', path }, signal);

	try {
		const png = await readFile(path, { signal });
		// PNG's IHDR dimensions are the coordinate space before host resizing.
		const width = png.readUInt32BE(16);
		const height = png.readUInt32BE(20);

		return {
			text: `Monitor ${Number(args.monitor ?? 0)}: ${width} × ${height} original pixels.`,
			images: [{ mime: 'image/png', data: png.toString('base64') }],
		};
	} finally {
		if (signal.aborted) await session.stop?.();
	}
}

export function desktop_tools(
	session: ToolSession,
	control: boolean,
) {
	function tool(
		op: string,
		description: string,
		properties: ExtensionJsonObject,
		required: string[] = [],
	): ExtensionTool {
		return {
			name: `desktop_${op}`,
			description,
			// Let the CLI validate raw actions. Host coercion can turn a null coordinate into 0.
			parameters: {
				type: 'object',
				properties,
				required,
				additionalProperties: false,
			},
			async run(args, signal) {
				if (op === 'screenshot')
					return screenshot(session, args, signal);
				const result = await session.request({ ...args, op }, signal);

				return { text: JSON.stringify(result), data: result };
			},
		};
	}

	const view = [
		tool(
			'monitors',
			'List shared monitors, their indices, origins, logical sizes and pixel sizes.',
			{},
		),
		tool(
			'screenshot',
			'See the latest frame of a shared monitor. Allow for redraw after input.',
			{ monitor },
		),
	];

	if (!control) return view;

	return [
		...view,
		tool('move', `Move the pointer. ${coordinates}`, point, [
			'x',
			'y',
		]),
		tool(
			'click',
			`Move and click once. ${coordinates}`,
			{ ...point, button },
			['x', 'y'],
		),
		tool(
			'drag',
			`Drag from x, y to to_x, to_y on the same monitor. ${coordinates}`,
			{ ...point, button, to_x: pixel, to_y: pixel },
			['x', 'y', 'to_x', 'to_y'],
		),
		tool(
			'scroll',
			'Scroll at the pointer. Positive steps scroll down or, if horizontal, right.',
			{ steps: { type: 'integer' }, horizontal: { type: 'boolean' } },
			['steps'],
		),
		tool(
			'key',
			'Send a key or chord such as ctrl+shift+a to the focused window.',
			{ chord: { type: 'string' } },
			['chord'],
		),
		tool(
			'type',
			'Type in the focused window. Printable ASCII, tab and newline. US key positions, Caps Lock off.',
			{ text: { type: 'string' } },
			['text'],
		),
	];
}
