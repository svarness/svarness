import type * as v from 'valibot';
import type { Fields } from './fields.ts';
import type { rpc_frame } from './rpc.ts';

export type TransportHandlers = {
	message: (value: v.InferInput<typeof rpc_frame>) => void;
	close: (error: Error) => void;
};

export type McpTransport = {
	start(handlers: TransportHandlers): Promise<void>;
	send(message: Fields, signal?: AbortSignal): Promise<void>;
	close(): Promise<void>;
	set_protocol_version?(version: string): void;
};

export { McpHttpError, StreamableHttpTransport } from './http.ts';

export { StdioTransport } from './stdio.ts';
