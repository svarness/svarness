import type { Model, SimpleStreamOptions } from './types.ts';

const azure_host_suffixes = [
	'openai.azure.com',
	'cognitiveservices.azure.com',
	'ai.azure.com',
];

export function azure_base_url(
	model: Model,
	options: SimpleStreamOptions,
): string {
	const env = options.env ?? {};
	let configured = model.baseUrl.trim();

	if (configured === '')
		configured = (env.AZURE_OPENAI_BASE_URL ?? '').trim();

	if (configured === '') {
		const resource = (env.AZURE_OPENAI_RESOURCE_NAME ?? '').trim();

		if (resource !== '')
			configured = `https://${resource}.openai.azure.com/openai/v1`;
	}

	if (configured === '')
		throw new Error(
			'Azure OpenAI needs a base URL: set model.baseUrl, AZURE_OPENAI_BASE_URL or AZURE_OPENAI_RESOURCE_NAME',
		);

	let url: URL;

	try {
		url = new URL(configured);
	} catch {
		throw new Error(`Invalid Azure OpenAI base URL: ${configured}`);
	}

	const path = url.pathname.replace(/\/+$/, '');

	const azure_host = azure_host_suffixes.some((suffix) =>
		url.hostname.endsWith(`.${suffix}`),
	);

	// A resource host serves the v1 API from `/openai/v1`; the catalog leaves the
	// base empty so the deployment is named in the body rather than the path.
	if (
		azure_host &&
		(path === '' ||
			path === '/openai' ||
			path === '/openai/v1/responses')
	) {
		url.pathname = '/openai/v1';
		url.search = '';
	}

	return url.toString().replace(/\/+$/, '');
}

/** Deployment name for the v1 API; `AZURE_OPENAI_DEPLOYMENT_NAME_MAP` maps model ids. */
export function azure_deployment(
	model: Model,
	options: SimpleStreamOptions,
): string {
	const map = (
		options.env?.AZURE_OPENAI_DEPLOYMENT_NAME_MAP ?? ''
	).trim();

	for (const entry of map.split(',')) {
		const [id, deployment] = entry.split('=');

		if (id === undefined || deployment === undefined) continue;

		if (id.trim() === model.id && deployment.trim() !== '')
			return deployment.trim();
	}

	return model.id;
}
