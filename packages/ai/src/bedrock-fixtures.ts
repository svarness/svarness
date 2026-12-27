import http2 from 'node:http2';
import { crc32 } from 'node:zlib';
import type { JsonObject } from './types.ts';
import { is_string, type WireObject } from './wire-values.ts';

function string_header(name: string, value: string): Buffer {
	const name_bytes = Buffer.from(name, 'utf8');
	const value_bytes = Buffer.from(value, 'utf8');

	const out = Buffer.alloc(
		1 + name_bytes.length + 1 + 2 + value_bytes.length,
	);

	let offset = 0;
	out.writeUInt8(name_bytes.length, offset);
	offset += 1;
	name_bytes.copy(out, offset);
	offset += name_bytes.length;
	out.writeUInt8(7, offset); // header value type 7: string
	offset += 1;
	out.writeUInt16BE(value_bytes.length, offset);
	offset += 2;
	value_bytes.copy(out, offset);

	return out;
}

function event_message(
	event_type: string,
	payload: WireObject,
): Buffer {
	const headers = Buffer.concat([
		string_header(':message-type', 'event'),
		string_header(':event-type', event_type),
		string_header(':content-type', 'application/json'),
	]);

	const body = Buffer.from(JSON.stringify(payload), 'utf8');
	const total = 12 + headers.length + body.length + 4;
	const prelude = Buffer.alloc(12);
	prelude.writeUInt32BE(total, 0);
	prelude.writeUInt32BE(headers.length, 4);
	prelude.writeUInt32BE(crc32(prelude.subarray(0, 8)) >>> 0, 8);
	const without_crc = Buffer.concat([prelude, headers, body]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(without_crc) >>> 0, 0);

	return Buffer.concat([without_crc, crc]);
}

export interface CapturedRequest {
	path: string;
	headers: Record<string, string | string[] | undefined>;
	body: JsonObject;
}

export type Frames = (
	body: JsonObject,
) => { type: string; payload: WireObject }[];

export async function with_server(
	frames: Frames,
	fn: (
		base_url: string,
		requests: CapturedRequest[],
	) => Promise<void>,
	response_headers: Record<string, string> = {},
): Promise<void> {
	const requests: CapturedRequest[] = [];
	const sessions = new Set<http2.ServerHttp2Session>();
	const server = http2.createServer();

	server.on('session', (session) => {
		sessions.add(session);
		session.on('close', () => sessions.delete(session));
	});

	server.on('stream', (stream, headers) => {
		// SAFETY: the server's `stream` event hands out a ServerHttp2Stream, while
		// the listener parameter is typed as its base `Http2Stream`.
		const request_stream = stream as http2.ServerHttp2Stream;
		const respond = request_stream.respond.bind(request_stream);
		let text = '';
		request_stream.on('data', (chunk) => {
			text += chunk;
		});
		request_stream.on('end', () => {
			let body: JsonObject = {};

			if (text !== '') {
				// SAFETY: this server wrote the request body as JSON.
				body = JSON.parse(text) as JsonObject;
			}

			requests.push({
				path: String(headers[':path']),
				// SAFETY: http2 request headers are exactly this incoming bag.
				headers: headers as CapturedRequest['headers'],
				body,
			});
			respond({
				':status': 200,
				'content-type': 'application/vnd.amazon.eventstream',
				...response_headers,
			});

			for (const frame of frames(body)) {
				request_stream.write(
					event_message(frame.type, frame.payload),
				);
			}

			request_stream.end();
		});
	});

	await new Promise<void>((resolve) =>
		server.listen(0, '127.0.0.1', resolve),
	);
	const address = server.address();

	if (address === null || is_string(address))
		throw new Error('no address');
	const base_url = `http://127.0.0.1:${address.port}`;

	try {
		await fn(base_url, requests);
	} finally {
		for (const session of sessions) session.destroy();
		await new Promise<void>((resolve) =>
			server.close(() => resolve()),
		);
	}
}
