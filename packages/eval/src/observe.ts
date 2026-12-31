import { redact_text } from '@svarness/local';
import { default_auth_path, stored_secrets } from '@svarness/model';
import {
	open_observability,
	type Database,
	type Redact,
} from '@svarness/store';
export const eval_redactor =
	(auth_path: string): Redact =>
	(text) =>
		redact_text(text, stored_secrets(auth_path)).text;

export function eval_log(
	db: Database,
	report: (text: string) => void,
) {
	return open_observability(db, {
		redact: eval_redactor(default_auth_path()),
		on_error: (message) =>
			report(`Observability write failed: ${message}`),
	});
}
