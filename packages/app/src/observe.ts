import { keep_opaque, redact_text } from '@svarness/local';
import type { ModelAccess } from '@svarness/model';
import type { Redact } from '@svarness/observability';
import { stored_extension_secrets } from './extensions/credentials.ts';
import { stored_private_redactions } from './extensions/private/redactions.ts';

export const known_secrets = (
	live: typeof import('@svarness/model'),
	access: Pick<ModelAccess, 'auth_path'>,
) => [
	...live.stored_secrets(access.auth_path),
	...stored_private_redactions(access.auth_path),
	...stored_extension_secrets(access.auth_path),
];

export function log_redactor(
	live: typeof import('@svarness/model') | undefined,
	access: Pick<ModelAccess, 'auth_path'> | undefined,
	redactions?: () => readonly string[],
): Redact {
	function snapshot() {
		const keys = live && access ? known_secrets(live, access) : [];

		for (const value of redactions?.() ?? []) keys.push(value);

		return Object.assign(
			(text: string) => redact_text(text, keys).text,
			{
				keep_opaque: (value: string) => keep_opaque(value, keys),
			},
		);
	}

	return Object.assign((text: string) => snapshot()(text), {
		snapshot,
	});
}
