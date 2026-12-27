import { load_optional } from './optional.ts';
import type { GoogleAuthOptions } from 'google-auth-library';
import type {
	ApiKeyCredential,
	AuthInteraction,
	ModelAuth,
	ProviderEnv,
} from './types.ts';

/**
 * Auth for the cloud providers whose credentials are not one plain API key:
 * Cloudflare Workers AI and AI Gateway (key plus account and gateway ids),
 * Amazon Bedrock (bearer token, AWS profile or the AWS credential chain) and
 * Google Vertex AI (API key, service account file or Application Default
 * Credentials).
 *
 * These providers resolve through this module instead of the generic
 * environment-key path in `auth.ts`, because they need the stored credential,
 * several environment values and, for Vertex ADC, an access token minted at
 * request time. Dispatch is by provider id and the host's own
 * `auth.apiKey.resolve` hook still wins, so a registered provider keeps its own
 * behaviour.
 *
 * Two rules are shared with `auth.ts`:
 * - a stored credential owns the provider; ambient values fill the fields it
 *   does not store (a Cloudflare credential may hold only the key);
 * - checking a provider never mints a token and never reads a credentials file
 *   beyond testing that it exists, so `check_auth` stays offline.
 */

const CLOUDFLARE_API_KEY = 'CLOUDFLARE_API_KEY';
const CLOUDFLARE_ACCOUNT_ID = 'CLOUDFLARE_ACCOUNT_ID';
const CLOUDFLARE_GATEWAY_ID = 'CLOUDFLARE_GATEWAY_ID';

const AWS_BEARER_TOKEN_BEDROCK = 'AWS_BEARER_TOKEN_BEDROCK';
const AWS_PROFILE = 'AWS_PROFILE';
const AWS_ACCESS_KEY_ID = 'AWS_ACCESS_KEY_ID';
const AWS_SECRET_ACCESS_KEY = 'AWS_SECRET_ACCESS_KEY';

const AWS_CONTAINER_CREDENTIALS_RELATIVE_URI =
	'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI';

const AWS_CONTAINER_CREDENTIALS_FULL_URI =
	'AWS_CONTAINER_CREDENTIALS_FULL_URI';

const AWS_WEB_IDENTITY_TOKEN_FILE = 'AWS_WEB_IDENTITY_TOKEN_FILE';

const GOOGLE_CLOUD_API_KEY = 'GOOGLE_CLOUD_API_KEY';

const GOOGLE_APPLICATION_CREDENTIALS =
	'GOOGLE_APPLICATION_CREDENTIALS';

const GOOGLE_CLOUD_PROJECT = 'GOOGLE_CLOUD_PROJECT';
const GCLOUD_PROJECT = 'GCLOUD_PROJECT';
const GOOGLE_CLOUD_LOCATION = 'GOOGLE_CLOUD_LOCATION';

/** Where `gcloud auth application-default login` writes its credentials. */
export const VERTEX_ADC_PATH =
	'~/.config/gcloud/application_default_credentials.json';

/** Scope every Vertex AI request needs from an ADC access token. */
export const CLOUD_PLATFORM_SCOPE =
	'https://www.googleapis.com/auth/cloud-platform';

/** One access-token request for Application Default Credentials. */
export type CloudTokenRequest = {
	/** Credentials file; absent means Google's default ADC lookup. */
	key_filename?: string;
	scopes: readonly string[];
	signal?: AbortSignal;
};

/**
 * Ambient inputs the cloud hooks need. `env` is the caller's environment
 * reader (provider env overlay, then `process.env`); the rest are injectable so
 * tests never read a real home directory or reach a token endpoint.
 */
export type CloudAuthContext = {
	env: (name: string) => string | undefined;
	/** True when the file exists. `~` is expanded before the call. */
	file_exists: (path: string) => boolean | Promise<boolean>;
	homedir: () => string | Promise<string>;
	/** Vertex ADC access token, minted only when a request is authorized. */
	access_token: (request: CloudTokenRequest) => Promise<string>;
};

/** Overrides a caller may supply for the ambient parts of the context. */
export type CloudAuthOverrides = {
	file_exists?: CloudAuthContext['file_exists'];
	homedir?: CloudAuthContext['homedir'];
	access_token?: CloudAuthContext['access_token'];
};

/**
 * What a provider's credentials resolve to, before any request-time token.
 * `token_source` marks a plan that authorizes with a minted `Authorization`
 * header instead of an API key.
 */
export type CloudAuthPlan = {
	auth: ModelAuth;
	env?: ProviderEnv;
	source?: string;
	token_source?: { key_filename: string };
};

export type CloudAuthHooks = {
	login(
		interaction: AuthInteraction,
		signal: AbortSignal,
	): Promise<ApiKeyCredential>;
	resolve(
		credential: ApiKeyCredential | undefined,
		context: CloudAuthContext,
		signal: AbortSignal,
	): Promise<CloudAuthPlan | undefined>;
	/** Message for a provider with no usable credential or ambient setup. */
	missing(provider_name: string): string;
};

/** A blank value counts as absent, so an empty login falls back to ambient. */
function present(value: string | undefined): string | undefined {
	return value && value.trim().length > 0 ? value : undefined;
}

function env_value(
	context: CloudAuthContext,
	name: string,
): string | undefined {
	return present(context.env(name));
}

/**
 * Stored value for one name. The API key lives in `key`; every other name is
 * provider config in `env`, so a credential carrying only the key still picks
 * up the account id from the environment.
 */
function credential_value(
	credential: ApiKeyCredential | undefined,
	name: string,
): string | undefined {
	if (!credential) return undefined;

	return present(
		name === CLOUDFLARE_API_KEY
			? credential.key
			: credential.env?.[name],
	);
}

async function absolute_path(
	path: string,
	context: CloudAuthContext,
): Promise<string> {
	if (!path.startsWith('~')) return path;

	const home = (await context.homedir()).replace(/\/+$/, '');

	return home + path.slice(1);
}

function select_method(
	interaction: AuthInteraction,
	message: string,
	options: { id: string; label: string }[],
	signal: AbortSignal,
): Promise<string> {
	return interaction.prompt({
		type: 'select',
		message,
		options,
		signal,
	});
}

function cloudflare_hooks(
	kind: 'workers-ai' | 'ai-gateway',
): CloudAuthHooks {
	const gateway = kind === 'ai-gateway';

	return {
		missing(provider_name) {
			return gateway
				? `No credentials for ${provider_name}. Sign in or set ${CLOUDFLARE_API_KEY}, ${CLOUDFLARE_ACCOUNT_ID} and ${CLOUDFLARE_GATEWAY_ID}.`
				: `No credentials for ${provider_name}. Sign in or set ${CLOUDFLARE_API_KEY} and ${CLOUDFLARE_ACCOUNT_ID}.`;
		},
		async login(interaction, signal) {
			signal.throwIfAborted();

			const key = await interaction.prompt({
				type: 'secret',
				message: 'Enter Cloudflare API key',
				signal,
			});

			signal.throwIfAborted();

			const account_id = await interaction.prompt({
				type: 'text',
				message: 'Enter Cloudflare account ID',
				signal,
			});

			signal.throwIfAborted();

			const env: ProviderEnv = {
				[CLOUDFLARE_ACCOUNT_ID]: account_id,
			};

			if (gateway) {
				env[CLOUDFLARE_GATEWAY_ID] = await interaction.prompt({
					type: 'text',
					message: 'Enter Cloudflare AI Gateway ID',
					signal,
				});

				signal.throwIfAborted();
			}

			return { type: 'api_key', key, env };
		},
		async resolve(credential, context, signal) {
			signal.throwIfAborted();

			const api_key =
				credential_value(credential, CLOUDFLARE_API_KEY) ??
				env_value(context, CLOUDFLARE_API_KEY);

			const account_id =
				credential_value(credential, CLOUDFLARE_ACCOUNT_ID) ??
				env_value(context, CLOUDFLARE_ACCOUNT_ID);

			const gateway_id = gateway
				? (credential_value(credential, CLOUDFLARE_GATEWAY_ID) ??
					env_value(context, CLOUDFLARE_GATEWAY_ID))
				: undefined;

			if (!api_key || !account_id || (gateway && !gateway_id))
				return undefined;

			const env: ProviderEnv = {
				[CLOUDFLARE_ACCOUNT_ID]: account_id,
			};

			if (gateway_id) env[CLOUDFLARE_GATEWAY_ID] = gateway_id;

			const source = credential
				? 'stored credential'
				: CLOUDFLARE_API_KEY;

			// The gateway carries the Cloudflare key in its own header and must not
			// let a provider default add an Anthropic or OpenAI key header as well.
			if (gateway)
				return {
					auth: {
						headers: {
							'cf-aig-authorization': `Bearer ${api_key}`,
							Authorization: null,
							'x-api-key': null,
						},
					},
					env,
					source,
				};

			return { auth: { apiKey: api_key }, env, source };
		},
	};
}

function bedrock_hooks(): CloudAuthHooks {
	return {
		missing(provider_name) {
			return `No credentials for ${provider_name}. Sign in, set ${AWS_BEARER_TOKEN_BEDROCK}, or configure an AWS profile or credential chain.`;
		},
		async login(interaction, signal) {
			signal.throwIfAborted();

			const method = await select_method(
				interaction,
				'Select Amazon Bedrock authentication method:',
				[
					{ id: 'bearer-token', label: 'Bearer token' },
					{ id: 'aws-profile', label: 'AWS profile' },
					{
						id: 'credential-chain',
						label: 'Existing AWS credential chain',
					},
				],
				signal,
			);

			signal.throwIfAborted();

			if (method === 'bearer-token')
				return {
					type: 'api_key',
					key: await interaction.prompt({
						type: 'secret',
						message: 'Enter Amazon Bedrock bearer token',
						signal,
					}),
				};

			interaction.notify({
				type: 'info',
				message:
					'Amazon Bedrock supports AWS profiles, IAM credentials, and role-based credentials.',
				links: [
					{
						label: 'AWS credential provider chain',
						url: 'https://docs.aws.amazon.com/sdkref/latest/guide/standardized-credentials.html',
					},
				],
			});

			if (method === 'aws-profile')
				return {
					type: 'api_key',
					env: {
						[AWS_PROFILE]: await interaction.prompt({
							type: 'text',
							message: 'Enter AWS profile name',
							signal,
						}),
					},
				};

			if (method !== 'credential-chain')
				throw new Error(
					`Unknown Amazon Bedrock auth method: ${method}`,
				);

			await interaction.prompt({
				type: 'text',
				message:
					'Configure AWS credentials, then press Enter to continue',
				signal,
			});

			return { type: 'api_key' };
		},
		async resolve(credential, context, signal) {
			signal.throwIfAborted();

			// A bearer token is the only value Bedrock takes as an api key; every
			// other source is ambient and resolved by the AWS SDK inside the
			// adapter, so the request passes through with the stored env only.
			const key = present(credential?.key);

			if (key)
				return {
					auth: { apiKey: key },
					env: credential?.env,
					source: 'stored credential',
				};

			if (env_value(context, AWS_BEARER_TOKEN_BEDROCK))
				return { auth: {}, source: AWS_BEARER_TOKEN_BEDROCK };

			const stored_profile = present(credential?.env?.[AWS_PROFILE]);

			const profile =
				stored_profile ?? env_value(context, AWS_PROFILE);

			if (profile)
				return {
					auth: {},
					env: credential?.env,
					source: stored_profile ? 'stored credential' : AWS_PROFILE,
				};

			if (
				env_value(context, AWS_ACCESS_KEY_ID) &&
				env_value(context, AWS_SECRET_ACCESS_KEY)
			)
				return { auth: {}, source: 'AWS access keys' };

			if (env_value(context, AWS_CONTAINER_CREDENTIALS_RELATIVE_URI))
				return { auth: {}, source: 'ECS task role' };

			if (env_value(context, AWS_CONTAINER_CREDENTIALS_FULL_URI))
				return { auth: {}, source: 'ECS task role' };

			if (env_value(context, AWS_WEB_IDENTITY_TOKEN_FILE))
				return { auth: {}, source: 'web identity token' };

			return undefined;
		},
	};
}

function vertex_hooks(): CloudAuthHooks {
	return {
		missing(provider_name) {
			return `No credentials for ${provider_name}. Sign in, set ${GOOGLE_CLOUD_API_KEY}, or set ${GOOGLE_CLOUD_PROJECT} and ${GOOGLE_CLOUD_LOCATION} for Application Default Credentials.`;
		},
		async login(interaction, signal) {
			signal.throwIfAborted();

			const method = await select_method(
				interaction,
				'Select Google Vertex AI authentication method:',
				[
					{ id: 'api-key', label: 'Google Cloud API key' },
					{ id: 'adc', label: 'Application Default Credentials' },
					{
						id: 'service-account',
						label: 'Service account credentials file',
					},
				],
				signal,
			);

			signal.throwIfAborted();

			if (method === 'api-key')
				return {
					type: 'api_key',
					key: await interaction.prompt({
						type: 'secret',
						message: 'Enter Google Cloud API key',
						signal,
					}),
				};

			if (method !== 'adc' && method !== 'service-account')
				throw new Error(
					`Unknown Google Vertex AI auth method: ${method}`,
				);

			interaction.notify({
				type: 'info',
				message:
					method === 'adc'
						? 'Run `gcloud auth application-default login`, then provide the project and location.'
						: 'Provide a service account credentials file, project, and location.',
				links: [
					{
						label: 'Application Default Credentials',
						url: 'https://cloud.google.com/docs/authentication/provide-credentials-adc',
					},
				],
			});

			const project = await interaction.prompt({
				type: 'text',
				message: 'Enter Google Cloud project ID',
				signal,
			});

			signal.throwIfAborted();

			const location = await interaction.prompt({
				type: 'text',
				message: 'Enter Google Cloud location',
				signal,
			});

			signal.throwIfAborted();

			const credentials_path =
				method === 'service-account'
					? await interaction.prompt({
							type: 'text',
							message: 'Enter service account credentials file path',
							signal,
						})
					: undefined;

			signal.throwIfAborted();

			const env: ProviderEnv = {
				[GOOGLE_CLOUD_PROJECT]: project,
				[GOOGLE_CLOUD_LOCATION]: location,
			};

			if (credentials_path)
				env[GOOGLE_APPLICATION_CREDENTIALS] = credentials_path;

			return { type: 'api_key', env };
		},
		async resolve(credential, context, signal) {
			signal.throwIfAborted();

			const stored_key = present(credential?.key);

			const ambient_key = stored_key
				? undefined
				: env_value(context, GOOGLE_CLOUD_API_KEY);

			const api_key = stored_key ?? ambient_key;

			if (api_key)
				return {
					auth: { apiKey: api_key },
					env: credential?.env,
					source: stored_key
						? 'stored credential'
						: GOOGLE_CLOUD_API_KEY,
				};

			// ADC: a credentials file plus project and location. Neither a path nor a
			// project id is ever passed off as an api key.
			const credentials_path =
				present(credential?.env?.[GOOGLE_APPLICATION_CREDENTIALS]) ??
				env_value(context, GOOGLE_APPLICATION_CREDENTIALS);

			const adc_path = await absolute_path(
				credentials_path ?? VERTEX_ADC_PATH,
				context,
			);

			signal.throwIfAborted();

			if (!(await context.file_exists(adc_path))) return undefined;

			signal.throwIfAborted();

			const project =
				present(credential?.env?.[GOOGLE_CLOUD_PROJECT]) ??
				env_value(context, GOOGLE_CLOUD_PROJECT) ??
				env_value(context, GCLOUD_PROJECT);

			const location =
				present(credential?.env?.[GOOGLE_CLOUD_LOCATION]) ??
				env_value(context, GOOGLE_CLOUD_LOCATION);

			if (!project || !location) return undefined;

			return {
				auth: {},
				env: {
					[GOOGLE_CLOUD_PROJECT]: project,
					[GOOGLE_CLOUD_LOCATION]: location,
				},
				source: credential
					? 'stored credential'
					: 'gcloud application default credentials',
				token_source: { key_filename: adc_path },
			};
		},
	};
}

const CLOUD_HOOKS: ReadonlyMap<string, CloudAuthHooks> = new Map([
	['cloudflare-workers-ai', cloudflare_hooks('workers-ai')],
	['cloudflare-ai-gateway', cloudflare_hooks('ai-gateway')],
	['amazon-bedrock', bedrock_hooks()],
	['google-vertex', vertex_hooks()],
]);

/** Hooks for a catalogue id, or undefined for a provider with generic auth. */
export function cloud_auth_hooks(
	id: string,
): CloudAuthHooks | undefined {
	return CLOUD_HOOKS.get(id);
}

/**
 * Header authorizing a plan that needs a minted token. Returns undefined for
 * every plan that already carries its own api key or headers.
 */
export async function cloud_authorization_header(
	plan: CloudAuthPlan,
	context: CloudAuthContext,
	signal: AbortSignal,
): Promise<string | undefined> {
	if (!plan.token_source) return undefined;

	signal.throwIfAborted();

	const token = await context.access_token({
		key_filename: plan.token_source.key_filename,
		scopes: [CLOUD_PLATFORM_SCOPE],
		signal,
	});

	signal.throwIfAborted();

	if (!present(token))
		throw new Error(
			'Application Default Credentials returned no access token.',
		);

	return `Bearer ${token}`;
}

/**
 * Default `file_exists` via node:fs, imported on use so a browser bundle that
 * never checks a cloud provider loads no Node builtin. Browser contexts answer
 * false, which leaves ADC unconfigured rather than guessed.
 */
export async function default_file_exists(
	path: string,
): Promise<boolean> {
	try {
		const fs = await import('node:fs/promises');

		await fs.access(path);

		return true;
	} catch {
		return false;
	}
}

/** Default home directory, imported on use for the same reason as above. */
export async function default_homedir(): Promise<string> {
	const os = await import('node:os');

	return os.homedir();
}

/**
 * Default Vertex ADC token: `google-auth-library` is imported only when a
 * request actually needs a token, so api-key and every other provider loads
 * neither the library nor its dependencies.
 */
export async function default_access_token(
	request: CloudTokenRequest,
): Promise<string> {
	request.signal?.throwIfAborted();

	const { GoogleAuth } = await load_optional(
		'google-auth-library',
		() => import('google-auth-library'),
	);

	const options: GoogleAuthOptions = { scopes: [...request.scopes] };

	if (request.key_filename)
		options.keyFilename = request.key_filename;

	const auth = new GoogleAuth(options);
	const issued = await auth.getAccessToken();
	const token = present(issued ?? undefined);

	request.signal?.throwIfAborted();

	if (!token)
		throw new Error(
			'Application Default Credentials returned no access token.',
		);

	return token;
}
