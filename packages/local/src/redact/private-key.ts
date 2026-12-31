import type { RedactionSpan } from './patterns.ts';

const pem_header = '-----BEGIN (?:[A-Z0-9-]+ )*PRIVATE KEY-----';
const pem_footer = '-----END (?:[A-Z0-9-]+ )*PRIVATE KEY-----';
const pem_meta = '(?:Proc-Type|DEK-Info):[^\\r\\n]*';
const pem_body = '[ \\t]*[A-Za-z0-9+/]{16,}={0,2}';

const pem_any_line = `(?:${pem_meta}|[ \\t]*[A-Za-z0-9+/]+={0,2}[ \\t]*|[ \\t]*)`;

const pem_body_cont =
	'[ \\t]*(?:[A-Za-z0-9+/]{16,}={0,2}|[A-Za-z0-9+/]{1,15}={1,2})';

const private_key_pattern = new RegExp(
	`${pem_header}[ \\t]*(?:(?:\\r?\\n${pem_any_line})*\\r?\\n[ \\t]*${pem_footer}|(?:\\r?\\n(?:${pem_meta}|[ \\t]*))*\\r?\\n${pem_body}(?:[ \\t]*\\r?\\n${pem_body_cont})*)`,
	'g',
);

export function find_private_key_spans(
	text: string,
): RedactionSpan[] {
	return [...text.matchAll(private_key_pattern)].map((match) => ({
		start: match.index,
		end: match.index + match[0].length,
		label: 'Private Key',
	}));
}
