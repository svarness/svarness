import type { ExtensionJsonObject } from 'svarness';
import * as v from 'valibot';
import { json_object } from '../config.ts';
import type {
	McpTransport,
	TransportHandlers,
} from '../transport.ts';

export type Answer = (
	method: string,
	params: ExtensionJsonObject,
) => ExtensionJsonObject;

export function fake_server(
	capabilities: ExtensionJsonObject,
	answer: Answer,
	instructions?: string,
) {
	let handlers: TransportHandlers;

	const transport: McpTransport = {
		async start(listener) {
			handlers = listener;
		},
		async close() {},
		async send({ id, method, params }) {
			if (id === undefined || typeof method !== 'string') return;
			const input = v.parse(json_object, params ?? {});
			handlers.message({
				jsonrpc: '2.0',
				id,
				result:
					method === 'initialize'
						? {
								protocolVersion: input.protocolVersion,
								capabilities,
								serverInfo: { name: 'fake', version: '1' },
								...(instructions && { instructions }),
							}
						: answer(method, input),
			});
		},
	};

	return {
		...transport,
		changed() {
			handlers.message({
				jsonrpc: '2.0',
				method: 'notifications/tools/list_changed',
			});
		},
	};
}
