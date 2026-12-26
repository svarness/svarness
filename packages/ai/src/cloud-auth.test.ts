import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryCredentialStore, create_auth } from './auth.ts';
import type { CatalogEntry } from './catalog.ts';
import { catalog } from './catalog.ts';
import type { CloudTokenRequest } from './cloud-auth.ts';
import {
	CLOUD_PLATFORM_SCOPE,
	VERTEX_ADC_PATH,
	default_access_token,
} from './cloud-auth.ts';
import type {
	ApiKeyCredential,
	AuthEvent,
	AuthInteraction,
	AuthPrompt,
	Credential,
	Provider,
	ProviderAuth,
} from './types.ts';

const HOME = '/home/synthetic';
const ADC_FILE = `${HOME}/.config/gcloud/application_default_credentials.json`;

type CloudEntry = { id: string; name: string; env_keys: string[] };

const CLOUD_ENTRIES: CloudEntry[] = [
	{
		id: 'cloudflare-workers-ai',
		name: 'Cloudflare Workers AI',
		env_keys: ['CLOUDFLARE_API_KEY'],
	},
	{
		id: 'cloudflare-ai-gateway',
		name: 'Cloudflare AI Gateway',
		env_keys: ['CLOUDFLARE_API_KEY'],
	},
	{ id: 'amazon-bedrock', name: 'Amazon Bedrock', env_keys: [] },
	{
		id: 'google-vertex',
		name: 'Google Vertex AI',
		env_keys: ['GOOGLE_CLOUD_API_KEY'],
	},
];

function cloud_entry(entry: CloudEntry): CatalogEntry {
	return {
		provider: provider(entry.id, entry.name, {
			apiKey: { name: 'cloud credential', login: true },
		}),
		classifiers: [],
		env_keys: [...entry.env_keys],
	};
}

function provider(
	id: string,
	name: string,
	auth: ProviderAuth,
): Provider {
	return { id, name, auth, getModels: () => [] };
}

function cloud_entries(): CatalogEntry[] {
	return CLOUD_ENTRIES.map(cloud_entry);
}

type Prompt = { type: AuthPrompt['type']; message: string };

type Recorded = {
	interaction: AuthInteraction;
	prompts: AuthPrompt[];
	events: AuthEvent[];
};

/**
 * Synthetic interaction. Answers are consumed in order; a prompt beyond the
 * answers fails the test rather than hanging. `signal` is the login signal so
 * tests can prove it reaches every prompt.
 */
function interaction(
	answers: string[],
	signal: AbortSignal,
): Recorded {
	const prompts: AuthPrompt[] = [];
	const events: AuthEvent[] = [];

	return {
		prompts,
		events,
		interaction: {
			signal,
			async prompt(prompt) {
				prompts.push(prompt);

				const answer = answers.shift();

				if (answer === undefined)
					throw new Error(`unexpected prompt: ${prompt.message}`);

				return answer;
			},
			notify(event) {
				events.push(event);
			},
		},
	};
}

type Harness = {
	auth: ReturnType<typeof create_auth>;
	store: InMemoryCredentialStore;
	env: Record<string, string>;
	files: Set<string>;
	tokens: CloudTokenRequest[];
};

/** Offline auth over the four cloud ids: synthetic env, files and tokens. */
function harness(
	options: {
		env?: Record<string, string>;
		files?: string[];
		token?: string;
		entries?: CatalogEntry[];
	} = {},
): Harness {
	const store = new InMemoryCredentialStore();
	const env = { ...options.env };
	const files = new Set(options.files ?? []);
	const tokens: CloudTokenRequest[] = [];

	const auth = create_auth(
		store,
		options.entries ?? cloud_entries(),
		{
			env: (name) => env[name],
			cloud: {
				file_exists: (path) => files.has(path),
				homedir: () => HOME,
				access_token: async (request) => {
					tokens.push(request);

					return options.token ?? 'synthetic-token';
				},
			},
		},
	);

	return { auth, store, env, files, tokens };
}

function prompts_of(recorded: Recorded): Prompt[] {
	return recorded.prompts.map(({ type, message }) => ({
		type,
		message,
	}));
}

function stored(
	h: Harness,
	id: string,
): Promise<Credential | undefined> {
	return h.store.read(id);
}

function stored_api_key(
	credential: Credential | undefined,
): ApiKeyCredential {
	if (credential?.type !== 'api_key')
		assert.fail('expected a stored api_key credential');

	return credential;
}

// Cloudflare

void test('cloudflare workers ai login asks for the key and account id, then authorizes with both', async () => {
	const h = harness();
	const controller = new AbortController();

	const recorded = interaction(
		['cf-key', 'acct-1'],
		controller.signal,
	);

	await h.auth.login(
		'cloudflare-workers-ai',
		'api_key',
		recorded.interaction,
	);

	assert.deepEqual(prompts_of(recorded), [
		{ type: 'secret', message: 'Enter Cloudflare API key' },
		{ type: 'text', message: 'Enter Cloudflare account ID' },
	]);
	assert.deepEqual(recorded.events, []);
	assert.ok(
		recorded.prompts.every(
			(prompt) => prompt.signal === controller.signal,
		),
		'every prompt carries the login signal',
	);
	assert.deepEqual(
		stored_api_key(await stored(h, 'cloudflare-workers-ai')),
		{
			type: 'api_key',
			key: 'cf-key',
			env: { CLOUDFLARE_ACCOUNT_ID: 'acct-1' },
		},
	);
	assert.deepEqual(await h.auth.check_auth('cloudflare-workers-ai'), {
		source: 'stored credential',
		type: 'api_key',
	});
	assert.deepEqual(
		await h.auth.authorize('cloudflare-workers-ai', {}),
		{
			apiKey: 'cf-key',
			env: { CLOUDFLARE_ACCOUNT_ID: 'acct-1' },
		},
	);
	assert.deepEqual(
		h.tokens,
		[],
		'no token is minted for a Cloudflare key',
	);

	await h.auth.logout('cloudflare-workers-ai');

	assert.equal(
		await h.auth.check_auth('cloudflare-workers-ai'),
		undefined,
	);
});

void test('cloudflare ai gateway login asks for the gateway id and authorizes with a bearer header', async () => {
	const h = harness();

	const recorded = interaction(
		['cf-key', 'acct-1', 'gw-1'],
		new AbortController().signal,
	);

	await h.auth.login(
		'cloudflare-ai-gateway',
		'api_key',
		recorded.interaction,
	);

	assert.deepEqual(prompts_of(recorded), [
		{ type: 'secret', message: 'Enter Cloudflare API key' },
		{ type: 'text', message: 'Enter Cloudflare account ID' },
		{ type: 'text', message: 'Enter Cloudflare AI Gateway ID' },
	]);
	assert.deepEqual(
		stored_api_key(await stored(h, 'cloudflare-ai-gateway')),
		{
			type: 'api_key',
			key: 'cf-key',
			env: {
				CLOUDFLARE_ACCOUNT_ID: 'acct-1',
				CLOUDFLARE_GATEWAY_ID: 'gw-1',
			},
		},
	);
	assert.deepEqual(await h.auth.check_auth('cloudflare-ai-gateway'), {
		source: 'stored credential',
		type: 'api_key',
	});

	const authorized = await h.auth.authorize(
		'cloudflare-ai-gateway',
		{},
	);

	assert.deepEqual(authorized, {
		headers: {
			'cf-aig-authorization': 'Bearer cf-key',
			Authorization: null,
			'x-api-key': null,
		},
		env: {
			CLOUDFLARE_ACCOUNT_ID: 'acct-1',
			CLOUDFLARE_GATEWAY_ID: 'gw-1',
		},
	});
	assert.equal(
		'apiKey' in authorized,
		false,
		'the gateway key is a header',
	);
});

void test('cloudflare fills a missing account id from the environment and names the source', async () => {
	const h = harness({ env: { CLOUDFLARE_ACCOUNT_ID: 'acct-env' } });

	await h.store.modify('cloudflare-workers-ai', async () => ({
		type: 'api_key',
		key: 'stored-key',
	}));

	assert.deepEqual(
		await h.auth.authorize('cloudflare-workers-ai', {}),
		{
			apiKey: 'stored-key',
			env: { CLOUDFLARE_ACCOUNT_ID: 'acct-env' },
		},
	);

	const ambient = harness({
		env: {
			CLOUDFLARE_API_KEY: 'cf-env-key',
			CLOUDFLARE_ACCOUNT_ID: 'acct-env',
		},
	});

	assert.deepEqual(
		await ambient.auth.check_auth('cloudflare-workers-ai'),
		{
			source: 'CLOUDFLARE_API_KEY',
			type: 'api_key',
		},
	);
	assert.deepEqual(
		await ambient.auth.authorize('cloudflare-workers-ai', {}),
		{
			apiKey: 'cf-env-key',
			env: { CLOUDFLARE_ACCOUNT_ID: 'acct-env' },
		},
	);
});

void test('cloudflare is unauthenticated without an account id', async () => {
	const h = harness({ env: { CLOUDFLARE_API_KEY: 'cf-env-key' } });

	assert.equal(
		await h.auth.check_auth('cloudflare-workers-ai'),
		undefined,
	);
	await assert.rejects(
		h.auth.authorize('cloudflare-workers-ai', {}),
		{
			message:
				'No credentials for Cloudflare Workers AI. Sign in or set CLOUDFLARE_API_KEY and CLOUDFLARE_ACCOUNT_ID.',
		},
	);

	const gateway = harness({
		env: {
			CLOUDFLARE_API_KEY: 'cf-env-key',
			CLOUDFLARE_ACCOUNT_ID: 'acct',
		},
	});

	assert.equal(
		await gateway.auth.check_auth('cloudflare-ai-gateway'),
		undefined,
	);
	await assert.rejects(
		gateway.auth.authorize('cloudflare-ai-gateway', {}),
		{
			message:
				'No credentials for Cloudflare AI Gateway. Sign in or set CLOUDFLARE_API_KEY, CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_GATEWAY_ID.',
		},
	);
});

void test('an explicit key authorizes a cloud provider without reading the store', async () => {
	const h = harness();

	await h.store.modify('cloudflare-workers-ai', async () => ({
		type: 'api_key',
		key: 'stored-key',
		env: { CLOUDFLARE_ACCOUNT_ID: 'stored-acct' },
	}));

	assert.deepEqual(
		await h.auth.authorize('cloudflare-workers-ai', {
			apiKey: 'request-key',
			env: { CLOUDFLARE_ACCOUNT_ID: 'request-acct' },
		}),
		{
			apiKey: 'request-key',
			env: { CLOUDFLARE_ACCOUNT_ID: 'request-acct' },
		},
	);
});

void test('a request header overrides a derived cloud header', async () => {
	const h = harness();

	await h.store.modify('cloudflare-ai-gateway', async () => ({
		type: 'api_key',
		key: 'cf-key',
		env: {
			CLOUDFLARE_ACCOUNT_ID: 'acct',
			CLOUDFLARE_GATEWAY_ID: 'gw',
		},
	}));

	const authorized = await h.auth.authorize('cloudflare-ai-gateway', {
		headers: { 'cf-aig-authorization': 'Bearer request-key' },
	});

	assert.deepEqual(authorized.headers, {
		'cf-aig-authorization': 'Bearer request-key',
		Authorization: null,
		'x-api-key': null,
	});
});

// Amazon Bedrock

void test('bedrock login stores a bearer token', async () => {
	const h = harness();

	const recorded = interaction(
		['bearer-token', 'br-token'],
		new AbortController().signal,
	);

	await h.auth.login(
		'amazon-bedrock',
		'api_key',
		recorded.interaction,
	);

	assert.deepEqual(prompts_of(recorded), [
		{
			type: 'select',
			message: 'Select Amazon Bedrock authentication method:',
		},
		{ type: 'secret', message: 'Enter Amazon Bedrock bearer token' },
	]);
	assert.deepEqual(recorded.prompts[0], {
		type: 'select',
		message: 'Select Amazon Bedrock authentication method:',
		options: [
			{ id: 'bearer-token', label: 'Bearer token' },
			{ id: 'aws-profile', label: 'AWS profile' },
			{
				id: 'credential-chain',
				label: 'Existing AWS credential chain',
			},
		],
		signal: recorded.interaction.signal,
	});
	assert.deepEqual(recorded.events, []);
	assert.deepEqual(
		stored_api_key(await stored(h, 'amazon-bedrock')),
		{
			type: 'api_key',
			key: 'br-token',
		},
	);
	assert.deepEqual(await h.auth.check_auth('amazon-bedrock'), {
		source: 'stored credential',
		type: 'api_key',
	});
	assert.deepEqual(await h.auth.authorize('amazon-bedrock', {}), {
		apiKey: 'br-token',
	});
});

void test('bedrock login stores an aws profile and authorizes a stored env with no key', async () => {
	const h = harness();

	const recorded = interaction(
		['aws-profile', 'prod'],
		new AbortController().signal,
	);

	await h.auth.login(
		'amazon-bedrock',
		'api_key',
		recorded.interaction,
	);

	assert.deepEqual(prompts_of(recorded), [
		{
			type: 'select',
			message: 'Select Amazon Bedrock authentication method:',
		},
		{ type: 'text', message: 'Enter AWS profile name' },
	]);
	assert.deepEqual(recorded.events, [
		{
			type: 'info',
			message:
				'Amazon Bedrock supports AWS profiles, IAM credentials, and role-based credentials.',
			links: [
				{
					label: 'AWS credential provider chain',
					url: 'https://docs.aws.amazon.com/sdkref/latest/guide/standardized-credentials.html',
				},
			],
		},
	]);
	assert.deepEqual(
		stored_api_key(await stored(h, 'amazon-bedrock')),
		{
			type: 'api_key',
			env: { AWS_PROFILE: 'prod' },
		},
	);
	assert.deepEqual(await h.auth.check_auth('amazon-bedrock'), {
		source: 'stored credential',
		type: 'api_key',
	});

	const authorized = await h.auth.authorize('amazon-bedrock', {});

	assert.deepEqual(authorized, { env: { AWS_PROFILE: 'prod' } });
	assert.equal(
		'apiKey' in authorized,
		false,
		'a profile is ambient, never an api key',
	);
});

void test('bedrock login stores an empty credential for an existing chain', async () => {
	const h = harness({
		env: {
			AWS_ACCESS_KEY_ID: 'AKIA-SYNTHETIC',
			AWS_SECRET_ACCESS_KEY: 'secret',
		},
	});

	const recorded = interaction(
		['credential-chain', ''],
		new AbortController().signal,
	);

	await h.auth.login(
		'amazon-bedrock',
		'api_key',
		recorded.interaction,
	);

	assert.deepEqual(prompts_of(recorded), [
		{
			type: 'select',
			message: 'Select Amazon Bedrock authentication method:',
		},
		{
			type: 'text',
			message:
				'Configure AWS credentials, then press Enter to continue',
		},
	]);
	assert.deepEqual(
		stored_api_key(await stored(h, 'amazon-bedrock')),
		{
			type: 'api_key',
		},
	);
	assert.deepEqual(await h.auth.check_auth('amazon-bedrock'), {
		source: 'AWS access keys',
		type: 'api_key',
	});
	assert.deepEqual(await h.auth.authorize('amazon-bedrock', {}), {});
});

void test('bedrock rejects an unknown login method', async () => {
	const h = harness();

	const recorded = interaction(
		['nope'],
		new AbortController().signal,
	);

	await assert.rejects(
		h.auth.login('amazon-bedrock', 'api_key', recorded.interaction),
		/Unknown Amazon Bedrock auth method: nope/,
	);
	assert.equal(await stored(h, 'amazon-bedrock'), undefined);
});

void test('bedrock reports the ambient credential chain in order', async () => {
	const cases: { env: Record<string, string>; source: string }[] = [
		{
			env: { AWS_BEARER_TOKEN_BEDROCK: 'br' },
			source: 'AWS_BEARER_TOKEN_BEDROCK',
		},
		{ env: { AWS_PROFILE: 'prod' }, source: 'AWS_PROFILE' },
		{
			env: {
				AWS_ACCESS_KEY_ID: 'AKIA-SYNTHETIC',
				AWS_SECRET_ACCESS_KEY: 'secret',
			},
			source: 'AWS access keys',
		},
		{
			env: {
				AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: '/v2/credentials/id',
			},
			source: 'ECS task role',
		},
		{
			env: {
				AWS_CONTAINER_CREDENTIALS_FULL_URI:
					'http://127.0.0.1/v2/credentials',
			},
			source: 'ECS task role',
		},
		{
			env: { AWS_WEB_IDENTITY_TOKEN_FILE: '/tmp/synthetic-token' },
			source: 'web identity token',
		},
		{
			env: {
				AWS_BEARER_TOKEN_BEDROCK: 'br',
				AWS_PROFILE: 'prod',
				AWS_ACCESS_KEY_ID: 'AKIA-SYNTHETIC',
				AWS_SECRET_ACCESS_KEY: 'secret',
			},
			source: 'AWS_BEARER_TOKEN_BEDROCK',
		},
		{
			env: {
				AWS_PROFILE: 'prod',
				AWS_ACCESS_KEY_ID: 'AKIA-SYNTHETIC',
				AWS_SECRET_ACCESS_KEY: 'secret',
			},
			source: 'AWS_PROFILE',
		},
	];

	for (const { env, source } of cases) {
		const h = harness({ env });

		assert.deepEqual(await h.auth.check_auth('amazon-bedrock'), {
			source,
			type: 'api_key',
		});
	}

	const bearer = harness({ env: { AWS_BEARER_TOKEN_BEDROCK: 'br' } });

	assert.deepEqual(
		await bearer.auth.authorize('amazon-bedrock', {}),
		{},
	);
	assert.equal(
		'AWS_BEARER_TOKEN_BEDROCK' in
			(await bearer.auth.authorize('amazon-bedrock', {})),
		false,
		'the ambient bearer token stays ambient',
	);
});

void test('bedrock without any credential is unauthenticated', async () => {
	const h = harness();

	assert.equal(await h.auth.check_auth('amazon-bedrock'), undefined);
	await assert.rejects(h.auth.authorize('amazon-bedrock', {}), {
		message:
			'No credentials for Amazon Bedrock. Sign in, set AWS_BEARER_TOKEN_BEDROCK, or configure an AWS profile or credential chain.',
	});
});

// Google Vertex AI

void test('vertex login stores a google cloud api key and authorizes with it', async () => {
	const h = harness();

	const recorded = interaction(
		['api-key', 'g-key'],
		new AbortController().signal,
	);

	await h.auth.login(
		'google-vertex',
		'api_key',
		recorded.interaction,
	);

	assert.deepEqual(prompts_of(recorded), [
		{
			type: 'select',
			message: 'Select Google Vertex AI authentication method:',
		},
		{ type: 'secret', message: 'Enter Google Cloud API key' },
	]);
	assert.deepEqual(recorded.prompts[0], {
		type: 'select',
		message: 'Select Google Vertex AI authentication method:',
		options: [
			{ id: 'api-key', label: 'Google Cloud API key' },
			{ id: 'adc', label: 'Application Default Credentials' },
			{
				id: 'service-account',
				label: 'Service account credentials file',
			},
		],
		signal: recorded.interaction.signal,
	});
	assert.deepEqual(stored_api_key(await stored(h, 'google-vertex')), {
		type: 'api_key',
		key: 'g-key',
	});
	assert.deepEqual(await h.auth.check_auth('google-vertex'), {
		source: 'stored credential',
		type: 'api_key',
	});
	assert.deepEqual(await h.auth.authorize('google-vertex', {}), {
		apiKey: 'g-key',
	});
	assert.deepEqual(h.tokens, [], 'an api key needs no token');
});

void test('vertex service account login checks without a token and authorizes with one', async () => {
	const h = harness({
		files: ['/tmp/synthetic-service-account.json'],
	});

	const recorded = interaction(
		[
			'service-account',
			'proj',
			'europe-west4',
			'/tmp/synthetic-service-account.json',
		],
		new AbortController().signal,
	);

	await h.auth.login(
		'google-vertex',
		'api_key',
		recorded.interaction,
	);

	assert.deepEqual(prompts_of(recorded), [
		{
			type: 'select',
			message: 'Select Google Vertex AI authentication method:',
		},
		{ type: 'text', message: 'Enter Google Cloud project ID' },
		{ type: 'text', message: 'Enter Google Cloud location' },
		{
			type: 'text',
			message: 'Enter service account credentials file path',
		},
	]);
	assert.deepEqual(recorded.events, [
		{
			type: 'info',
			message:
				'Provide a service account credentials file, project, and location.',
			links: [
				{
					label: 'Application Default Credentials',
					url: 'https://cloud.google.com/docs/authentication/provide-credentials-adc',
				},
			],
		},
	]);
	assert.deepEqual(stored_api_key(await stored(h, 'google-vertex')), {
		type: 'api_key',
		env: {
			GOOGLE_CLOUD_PROJECT: 'proj',
			GOOGLE_CLOUD_LOCATION: 'europe-west4',
			GOOGLE_APPLICATION_CREDENTIALS:
				'/tmp/synthetic-service-account.json',
		},
	});
	assert.deepEqual(await h.auth.check_auth('google-vertex'), {
		source: 'stored credential',
		type: 'api_key',
	});
	assert.equal(h.tokens.length, 0, 'a check never mints a token');

	const authorized = await h.auth.authorize('google-vertex', {});

	assert.deepEqual(authorized, {
		headers: { Authorization: 'Bearer synthetic-token' },
		env: {
			GOOGLE_CLOUD_PROJECT: 'proj',
			GOOGLE_CLOUD_LOCATION: 'europe-west4',
		},
	});
	assert.equal(
		'apiKey' in authorized,
		false,
		'the credentials file is never passed off as an api key',
	);
	assert.deepEqual(
		h.tokens.map(({ key_filename, scopes }) => ({
			key_filename,
			scopes,
		})),
		[
			{
				key_filename: '/tmp/synthetic-service-account.json',
				scopes: [CLOUD_PLATFORM_SCOPE],
			},
		],
	);
	assert.equal(h.tokens[0]?.signal?.aborted, false);
});

void test('vertex adc login resolves the default credentials file from the home directory', async () => {
	const h = harness({ files: [ADC_FILE] });

	const recorded = interaction(
		['adc', 'proj', 'us-central1'],
		new AbortController().signal,
	);

	await h.auth.login(
		'google-vertex',
		'api_key',
		recorded.interaction,
	);

	assert.deepEqual(prompts_of(recorded), [
		{
			type: 'select',
			message: 'Select Google Vertex AI authentication method:',
		},
		{ type: 'text', message: 'Enter Google Cloud project ID' },
		{ type: 'text', message: 'Enter Google Cloud location' },
	]);
	assert.deepEqual(recorded.events, [
		{
			type: 'info',
			message:
				'Run `gcloud auth application-default login`, then provide the project and location.',
			links: [
				{
					label: 'Application Default Credentials',
					url: 'https://cloud.google.com/docs/authentication/provide-credentials-adc',
				},
			],
		},
	]);
	assert.deepEqual(stored_api_key(await stored(h, 'google-vertex')), {
		type: 'api_key',
		env: {
			GOOGLE_CLOUD_PROJECT: 'proj',
			GOOGLE_CLOUD_LOCATION: 'us-central1',
		},
	});
	assert.equal(
		VERTEX_ADC_PATH,
		'~/.config/gcloud/application_default_credentials.json',
	);
	assert.deepEqual(await h.auth.check_auth('google-vertex'), {
		source: 'stored credential',
		type: 'api_key',
	});

	const authorized = await h.auth.authorize('google-vertex', {});

	assert.deepEqual(authorized, {
		headers: { Authorization: 'Bearer synthetic-token' },
		env: {
			GOOGLE_CLOUD_PROJECT: 'proj',
			GOOGLE_CLOUD_LOCATION: 'us-central1',
		},
	});
	assert.deepEqual(
		h.tokens.map(({ key_filename, scopes }) => ({
			key_filename,
			scopes,
		})),
		[{ key_filename: ADC_FILE, scopes: [CLOUD_PLATFORM_SCOPE] }],
	);
	assert.equal(h.tokens[0]?.signal?.aborted, false);
});

void test('vertex ambient adc names its source and authorizes from the environment', async () => {
	const h = harness({
		env: {
			GOOGLE_CLOUD_PROJECT: 'proj',
			GOOGLE_CLOUD_LOCATION: 'us-east5',
		},
		files: [ADC_FILE],
	});

	assert.deepEqual(await h.auth.check_auth('google-vertex'), {
		source: 'gcloud application default credentials',
		type: 'api_key',
	});
	assert.deepEqual(await h.auth.authorize('google-vertex', {}), {
		headers: { Authorization: 'Bearer synthetic-token' },
		env: {
			GOOGLE_CLOUD_PROJECT: 'proj',
			GOOGLE_CLOUD_LOCATION: 'us-east5',
		},
	});

	const keyless = harness({
		env: { GOOGLE_CLOUD_API_KEY: 'g-env-key' },
	});

	assert.deepEqual(await keyless.auth.check_auth('google-vertex'), {
		source: 'GOOGLE_CLOUD_API_KEY',
		type: 'api_key',
	});
	assert.deepEqual(
		await keyless.auth.authorize('google-vertex', {}),
		{
			apiKey: 'g-env-key',
		},
	);
	assert.deepEqual(
		keyless.tokens,
		[],
		'an ambient key needs no token',
	);
});

void test('vertex adc without project or credentials file is unauthenticated', async () => {
	const no_file = harness({
		env: {
			GOOGLE_CLOUD_PROJECT: 'proj',
			GOOGLE_CLOUD_LOCATION: 'us-east5',
		},
	});

	assert.equal(
		await no_file.auth.check_auth('google-vertex'),
		undefined,
	);
	await assert.rejects(no_file.auth.authorize('google-vertex', {}), {
		message:
			'No credentials for Google Vertex AI. Sign in, set GOOGLE_CLOUD_API_KEY, or set GOOGLE_CLOUD_PROJECT and GOOGLE_CLOUD_LOCATION for Application Default Credentials.',
	});
	assert.deepEqual(no_file.tokens, []);

	const no_project = harness({ files: [ADC_FILE] });

	assert.equal(
		await no_project.auth.check_auth('google-vertex'),
		undefined,
	);
	await assert.rejects(
		no_project.auth.authorize('google-vertex', {}),
		/No credentials for Google Vertex AI/,
	);
	assert.deepEqual(no_project.tokens, []);
});

void test('vertex reports a token that cannot be minted', async () => {
	const store = new InMemoryCredentialStore();

	const auth = create_auth(store, cloud_entries(), {
		env: (name) =>
			({
				GOOGLE_CLOUD_PROJECT: 'proj',
				GOOGLE_CLOUD_LOCATION: 'us-east5',
			})[name],
		cloud: {
			file_exists: (path) => path === ADC_FILE,
			homedir: () => HOME,
			access_token: async () => {
				throw new Error('synthetic token failure');
			},
		},
	});

	await assert.rejects(auth.authorize('google-vertex', {}), {
		message:
			'Application Default Credentials token failed for Google Vertex AI.',
		cause: new Error('synthetic token failure'),
	});

	const empty = create_auth(store, cloud_entries(), {
		env: (name) =>
			({
				GOOGLE_CLOUD_PROJECT: 'proj',
				GOOGLE_CLOUD_LOCATION: 'us-east5',
			})[name],
		cloud: {
			file_exists: () => true,
			homedir: () => HOME,
			access_token: async () => '',
		},
	});

	await assert.rejects(empty.authorize('google-vertex', {}), {
		message:
			'Application Default Credentials token failed for Google Vertex AI.',
		cause: new Error(
			'Application Default Credentials returned no access token.',
		),
	});
});

// Cross-cutting behaviour

void test('an aborted cloud login rejects and stores nothing', async () => {
	const h = harness();
	const controller = new AbortController();
	const reason = new Error('cancelled by synthetic test');

	const pending: AuthInteraction = {
		signal: controller.signal,
		prompt: () => new Promise(() => {}),
		notify: () => {},
	};

	const login = h.auth.login(
		'cloudflare-workers-ai',
		'api_key',
		pending,
	);

	controller.abort(reason);

	await assert.rejects(login, /cancelled by synthetic test/);
	assert.equal(await stored(h, 'cloudflare-workers-ai'), undefined);
});

void test('a provider with its own resolve hook keeps it instead of cloud auth', async () => {
	const custom: Provider = {
		id: 'google-vertex',
		name: 'Google Vertex AI',
		auth: {
			apiKey: {
				name: 'Vertex credentials',
				login: true,
				resolve: async () => ({
					auth: { apiKey: 'own-key' },
					source: 'custom',
				}),
			},
		},
		getModels: () => [],
	};

	const auth = create_auth(
		new InMemoryCredentialStore(),
		[
			{
				provider: custom,
				classifiers: [],
				env_keys: ['GOOGLE_CLOUD_API_KEY'],
			},
		],
		{
			env: () => undefined,
			cloud: {
				file_exists: () => {
					throw new Error('cloud auth must not run');
				},
			},
		},
	);

	assert.deepEqual(await auth.check_auth('google-vertex'), {
		source: 'custom',
		type: 'api_key',
	});
	assert.deepEqual(await auth.authorize('google-vertex', {}), {
		apiKey: 'own-key',
	});

	const recorded = interaction(
		['own-secret'],
		new AbortController().signal,
	);

	await auth.login('google-vertex', 'api_key', recorded.interaction);

	assert.deepEqual(prompts_of(recorded), [
		{ type: 'secret', message: 'Enter Vertex credentials' },
	]);
});

void test('the catalog cloud ids use cloud auth', async () => {
	const entries = catalog();

	const names = new Map(
		entries.map(({ provider }) => [provider.id, provider.name]),
	);

	for (const { id } of CLOUD_ENTRIES)
		assert.ok(names.has(id), `catalog has ${id}`);

	const h = harness({
		entries,
		env: {
			CLOUDFLARE_API_KEY: 'cf-env-key',
			CLOUDFLARE_ACCOUNT_ID: 'acct-env',
			AWS_PROFILE: 'prod',
		},
		files: [ADC_FILE],
	});

	assert.deepEqual(await h.auth.check_auth('cloudflare-workers-ai'), {
		source: 'CLOUDFLARE_API_KEY',
		type: 'api_key',
	});
	assert.deepEqual(await h.auth.check_auth('amazon-bedrock'), {
		source: 'AWS_PROFILE',
		type: 'api_key',
	});
	assert.equal(await h.auth.check_auth('google-vertex'), undefined);
	assert.deepEqual(await h.auth.check_auth('openai'), undefined);
});

void test('default vertex access tokens need a readable credentials file', async () => {
	await assert.rejects(
		default_access_token({
			key_filename: '/nonexistent/synthetic-service-account.json',
			scopes: [CLOUD_PLATFORM_SCOPE],
		}),
		/ENOENT|no such file/i,
	);
});
