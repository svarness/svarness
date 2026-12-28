export type TransportHandlers = {
	message: (value: unknown) => void;
	close: (error: Error) => void;
};

export type McpTransport = {
	start(handlers: TransportHandlers): Promise<void>;
	send(
		message: Record<string, unknown>,
		signal?: AbortSignal,
	): Promise<void>;
	close(): Promise<void>;
	set_protocol_version?(version: string): void;
};

export { McpHttpError, StreamableHttpTransport } from './http.ts';

export { StdioTransport } from './stdio.ts';
