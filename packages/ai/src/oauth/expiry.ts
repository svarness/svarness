// Existing auth files store expiry with the provider margin already
// deducted. Only apply the shared refresh window when reading them.
const OAUTH_REFRESH_WINDOW_MS = 5 * 60 * 1000;

const oauth_issue_skew_ms = {
	anthropic: 5 * 60 * 1000,
	openai: 3 * 60 * 1000,
	'openai-codex': 0,
	'github-copilot': 5 * 60 * 1000,
	'kimi-coding': 0,
	radius: 60_000,
	xai: 5 * 60 * 1000,
} as const;

/** `expires` for a token the provider says lives `expires_in_seconds` more. */
export function token_expiry(
	id: keyof typeof oauth_issue_skew_ms,
	expires_in_seconds: number,
	now: number = Date.now(),
): number {
	return absolute_expiry(id, now + expires_in_seconds * 1000);
}

/** `expires` for a token whose absolute expiry the provider reported. */
export function absolute_expiry(
	id: keyof typeof oauth_issue_skew_ms,
	expires_at_ms: number,
): number {
	return expires_at_ms - oauth_issue_skew_ms[id];
}

export function credential_needs_refresh(
	credential: { expires: number },
	now: number = Date.now(),
): boolean {
	return now + OAUTH_REFRESH_WINDOW_MS >= credential.expires;
}
