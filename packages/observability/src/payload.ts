export type Redact = ((text: string) => string) & {
	snapshot?: () => Redact;
	keep_opaque?: (value: string) => string | undefined;
};

export const redaction_snapshot = (redact: Redact) =>
	redact.snapshot?.() ?? redact;

export const max_payload_chars = 32_000;

export const max_error_chars = 2_000;

export type StoredJson =
	| string
	| number
	| boolean
	| null
	| StoredJson[]
	| { [key: string]: StoredJson };

export type Meta = Readonly<Record<string, StoredJson | undefined>>;

export function clip(text: string, max: number) {
	const keep = Math.max(0, max);

	return text.length <= keep
		? text
		: `${text.slice(0, keep)}\n[truncated ${text.length - keep} characters]`;
}

export function parse_stored(text: string): StoredJson | undefined {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

export function redact_arguments(
	text: string,
	redact: Redact,
): StoredJson {
	const masked = redact(text);

	return parse_stored(masked) ?? masked;
}

export type StoredPayload = { json: string; truncated: boolean };

export function stored_payload(
	meta: Meta,
	args: string | undefined,
	text: string | undefined,
	redact: Redact,
	cap = max_payload_chars,
): StoredPayload {
	let kept =
		args === undefined ? undefined : redact_arguments(args, redact);

	let truncated = false;
	const serialized = JSON.stringify(kept);

	if (serialized !== undefined && serialized.length > cap / 2) {
		kept = clip(serialized, Math.floor(cap / 2));
		truncated = true;
	}

	const masked = text === undefined ? undefined : redact(text);

	const build = (limit: number) => {
		const body =
			masked === undefined ? undefined : clip(masked, limit);

		return {
			body,
			json: JSON.stringify({
				...meta,
				...(kept !== undefined && { arguments: kept }),
				...(body !== undefined && { output: body }),
			}),
		};
	};

	let limit = masked?.length ?? 0;
	let built = build(limit);

	for (let i = 0; i < 4 && built.json.length > cap; i++) {
		limit = Math.min(limit, cap) - (built.json.length - cap) - 64;
		built = build(limit);
	}

	if (masked !== undefined && built.body !== masked) truncated = true;

	return { json: built.json, truncated };
}
