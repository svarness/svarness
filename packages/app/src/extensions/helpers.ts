import { change_report, error_text, has_code } from '@svarness/core';
import { process_env } from '@svarness/domain';
import type { HarnessApi } from '@svarness/domain/harness-api';
import {
	destructive_reason,
	git_identity,
	identity_args,
	inside,
	placeholder_note,
	redact_text,
} from '@svarness/local';
import { node_fetch } from '@svarness/model';
import { resolve } from 'node:path';
import { private_file } from './credentials.ts';
import { form_helpers } from './forms.ts';
import { declare_private_redactions } from './private/redactions.ts';
import { workspace } from './workspace.ts';

export function extension_helpers(
	config_dir = process.cwd(),
): HarnessApi['helpers'] {
	return {
		process_env: (options) => process_env(process.env, options),
		change_report,
		workspace,
		private_file(path, options) {
			if (!options) return private_file(path);
			const file = resolve(path);
			declare_private_redactions(config_dir, file, options.redact);

			return private_file(file);
		},
		inside,
		fetch_no_idle_timeout: (input, init) => node_fetch(input, init),
		git_identity: async (cwd) => {
			const identity = await git_identity(cwd);

			return {
				name: identity.name,
				email: identity.email,
				args: identity_args(identity),
				note: placeholder_note(identity),
			};
		},
		form: { ...form_helpers },
		text: (value) => (typeof value === 'string' ? value : ''),
		error_text,
		has_code,
		redact: (text) => redact_text(text).text,
		destructive: (command, cwd) => destructive_reason(command, cwd),
	};
}
