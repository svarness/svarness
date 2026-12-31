type Incoming = {
	id?: number;
	method?: string;
	params?: {
		textDocument?: { uri: string; text?: string; version?: number };
		contentChanges?: { text: string }[];
	};
};

type Doc = { text: string; version: number };

let buffer = Buffer.alloc(0);
const documents = new Map<string, Doc>();
const pull = process.env.FAKE_PULL === '1';

type Outgoing = {
	id?: number;
	method?: string;
	params?: unknown;
	result?: unknown;
};

const send = (message: Outgoing) => {
	const body = Buffer.from(
		JSON.stringify({ jsonrpc: '2.0', ...message }),
	);

	process.stdout.write(
		Buffer.concat([
			Buffer.from(`Content-Length: ${body.length}\r\n\r\n`),
			body,
		]),
	);
};

const range = {
	start: { line: 0, character: 2 },
	end: { line: 0, character: 5 },
};

const error = { range, severity: 1, source: 'fake', message: 'bad' };

const diagnostics_of = (text: string) =>
	text.includes('ERROR') ? [error] : [];

function publish(uri: string, { text, version }: Doc) {
	if (pull || text.includes('SILENT')) return;
	const method = 'textDocument/publishDiagnostics';

	if (text.includes('STALE'))
		send({
			method,
			params: { uri, version: version - 1, diagnostics: [error] },
		});
	send({
		method,
		params: { uri, version, diagnostics: diagnostics_of(text) },
	});
}

function result_of(method: string, document?: Doc) {
	switch (method) {
		case 'initialize':
			return { capabilities: pull ? { diagnosticProvider: {} } : {} };
		case 'textDocument/hover':
			return { contents: { kind: 'markdown', value: 'a number' } };
		case 'textDocument/definition':
			return [{ uri: 'file:///src/a.ts', range }];
		case 'textDocument/references':
			return [
				{ uri: 'file:///src/a.ts', range },
				{ uri: 'file:///src/b.ts', range },
			];
		case 'textDocument/documentSymbol':
			return [
				{
					name: 'Thing',
					kind: 5,
					range,
					children: [{ name: 'run', kind: 6, range }],
				},
			];
		case 'textDocument/diagnostic':
			return {
				kind: 'full',
				items: diagnostics_of(document?.text ?? ''),
			};
		default:
			return null;
	}
}

function handle({ id, method, params }: Incoming) {
	const uri = params?.textDocument?.uri ?? '';

	if (method === 'textDocument/didOpen' && params) {
		const document = {
			text: params.textDocument?.text ?? '',
			version: params.textDocument?.version ?? 0,
		};

		documents.set(uri, document);
		publish(uri, document);
	} else if (method === 'textDocument/didChange' && params) {
		const document = {
			text: params.contentChanges?.[0].text ?? '',
			version: params.textDocument?.version ?? 0,
		};

		documents.set(uri, document);
		publish(uri, document);
	} else if (method === 'exit') process.exit(0);
	else if (id !== undefined) {
		const document = documents.get(uri);

		if (document?.text === 'EXIT') process.exit(1);

		if (
			method === 'textDocument/diagnostic' &&
			document?.text.includes('SILENT')
		)
			return;
		send({ id, result: result_of(method ?? '', document) });
	}
}

process.stdin.on('data', (chunk: Buffer) => {
	buffer = Buffer.concat([buffer, chunk]);

	for (;;) {
		const end = buffer.indexOf('\r\n\r\n');

		if (end === -1) return;
		const header = buffer.subarray(0, end).toString();
		const length = Number(/Content-Length: (\d+)/.exec(header)?.[1]);

		if (buffer.length < end + 4 + length) return;

		const body = buffer
			.subarray(end + 4, end + 4 + length)
			.toString();

		buffer = buffer.subarray(end + 4 + length);
		handle(JSON.parse(body));
	}
});
