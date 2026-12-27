/**
 * System One classification, served by TypeSafe's API and by Cloudflare
 * Workers AI. Both take `{ state, questions }` and answer with one object per
 * question; they differ in endpoint, envelope and the way images travel.
 * A `bool` question goes out as `noul` and comes back under `noul`.
 */
import type {
	ClassifierAnswer,
	ClassifierChoiceQuestion,
	ClassifierContext,
	ClassifierModel,
	ClassifierQuestion,
	ClassifierResult,
	ClassifierScoreQuestion,
	ImageContent,
	JsonValue,
	SimpleStreamOptions,
	Usage,
} from '../types.ts';
import {
	is_boolean,
	is_number,
	is_object,
	is_string,
	text_of,
	type WireObject,
} from '../wire-values.ts';
import {
	describe_error,
	endpoint,
	finish,
	post_classifier,
	required_number,
	result_for,
	token_usage,
	unsupported,
} from './shared.ts';

/** Where a System One service wants images. */
type image_input = 'assets' | 'images' | 'state-image-urls';

/** What a transport assumes about a model that sets no `compat`. */
type detected = { image_input: image_input; opt_in_header: boolean };

/** A `bool` question as System One reads it: sent under `noul`. */
type system_one_bool_question = {
	type: 'noul';
	instructions: string;
	criteria: { true: string; false: string };
};

/** One question the service reads, `bool` included in its System One form. */
type system_one_question =
	| ClassifierChoiceQuestion
	| ClassifierScoreQuestion
	| system_one_bool_question;

/** One image asset the service reads out of the request. */
type system_one_asset = {
	type: 'image';
	format: string;
	data_base64: string;
};

/** The request body a transport sends: the state, its questions, its images. */
type system_one_request = {
	state: JsonValue;
	questions: Record<string, system_one_question>;
	images?: string[];
	assets?: Record<string, system_one_asset>;
};

/** The body TypeSafe reads: the model beside the request it answers. */
type typesafe_body = system_one_request & { model: string };

/** The body Workers AI reads: the model above the request under `input`. */
type cloudflare_body = { model: string; input: system_one_request };

type transport = {
	api: string;
	label: string;
	detect: (model: ClassifierModel) => detected;
	url: (
		model: ClassifierModel,
		options: SimpleStreamOptions,
	) => string;
	payload: (
		model: ClassifierModel,
		request: system_one_request,
	) => typesafe_body | cloudflare_body;
	output: (body: WireObject) => WireObject;
};

/** TypeSafe's opt-in header for its experimental image input. */
const OPT_IN_HEADER = 'TypeSafe-Danger-Zone-Images';

function is_openrouter(model: ClassifierModel): boolean {
	return (
		model.provider === 'openrouter' ||
		model.baseUrl.includes('openrouter.ai')
	);
}

/**
 * TypeSafe takes images as System One `assets` behind an opt-in header.
 * OpenRouter serves the same protocol but drops `assets`; it takes
 * `image_url` parts in the state instead. A model behind a proxy that hides
 * both the provider id and the OpenRouter host sets `compat.imageInput`.
 */
const typesafe: transport = {
	api: 'typesafe-system-one',
	label: 'System One API',
	detect: (model) =>
		is_openrouter(model)
			? { image_input: 'state-image-urls', opt_in_header: false }
			: { image_input: 'assets', opt_in_header: true },
	url: (model) => endpoint(model.baseUrl, 'systemone'),
	payload: (model, request) => ({ model: model.id, ...request }),
	output: (body) => body,
};

const ACCOUNT_PLACEHOLDER = '{CLOUDFLARE_ACCOUNT_ID}';
const GATEWAY_PLACEHOLDER = '{CLOUDFLARE_GATEWAY_ID}';

/**
 * Cloudflare keeps the account id in the base URL. It arrives as a
 * `{CLOUDFLARE_ACCOUNT_ID}` placeholder, so the configured provider env fills
 * it in; a placeholder with no value stays visible in the error the endpoint
 * returns rather than turning into a silent `undefined` path.
 */
function cloudflare_base_url(
	model: ClassifierModel,
	options: SimpleStreamOptions,
): string {
	const env = options.env;

	if (!env) return model.baseUrl;

	return model.baseUrl
		.replaceAll(
			ACCOUNT_PLACEHOLDER,
			env.CLOUDFLARE_ACCOUNT_ID ?? ACCOUNT_PLACEHOLDER,
		)
		.replaceAll(
			GATEWAY_PLACEHOLDER,
			env.CLOUDFLARE_GATEWAY_ID ?? GATEWAY_PLACEHOLDER,
		);
}

function cloudflare_error<T>(errors: T): string {
	if (Array.isArray(errors)) {
		const messages: string[] = [];

		for (const error of errors)
			if (is_object(error) && is_string(error.message))
				messages.push(error.message);

		if (messages.length > 0)
			return `Cloudflare Workers AI error: ${messages.join('; ')}`;
	}

	return 'Cloudflare Workers AI request failed';
}

/**
 * Cloudflare wraps the output in its API envelope. Third-party models such as
 * `typesafe/jev` add a run record with a `state`; Cloudflare's own models
 * answer with `answers` directly inside the envelope.
 */
function cloudflare_output(body: WireObject): WireObject {
	if (body.success === false)
		throw new Error(cloudflare_error(body.errors));

	const result = body.result;

	if (!is_object(result))
		throw new Error(
			'Cloudflare Workers AI returned an unexpected response',
		);

	if ('answers' in result) return result;

	if (result.state !== 'Completed')
		throw new Error(
			`Cloudflare Workers AI run did not complete (state: ${String(result.state)})`,
		);

	if (!is_object(result.result))
		throw new Error(
			'Cloudflare Workers AI returned an unexpected response',
		);

	return result.result;
}

/**
 * System One on Workers AI: `POST <baseUrl>/run` with `{ model, input }`.
 * Clef models take images as a list of data URLs; TypeSafe's models take them
 * as `assets`, without TypeSafe's opt-in header. The catalog sets
 * `compat.imageInput`; the model-id check only covers models without it.
 */
const cloudflare: transport = {
	api: 'cloudflare-workers-ai-system-one',
	label: 'Cloudflare Workers AI',
	detect: (model) => ({
		image_input: model.id.startsWith('@cf/cloudflare/clef')
			? 'images'
			: 'assets',
		opt_in_header: false,
	}),
	url: (model, options) =>
		endpoint(cloudflare_base_url(model, options), 'run'),
	payload: (model, request) => ({ model: model.id, input: request }),
	output: cloudflare_output,
};

const transports = new Map<string, transport>([
	[typesafe.api, typesafe],
	[cloudflare.api, cloudflare],
]);

/** The asset `format` System One names for each image type it carries. */
const ASSET_FORMATS = new Map([
	['image/png', 'png'],
	['image/jpeg', 'jpeg'],
]);

const DATA_URL_TYPES = new Set([
	'image/png',
	'image/jpeg',
	'image/webp',
]);

/** Clef accepts at most this many data-URL images per request. */
const MAX_DATA_URL_IMAGES = 4;

/** Adds the context images to `request` in the form the service reads. */
function add_images(
	label: string,
	model: ClassifierModel,
	input: image_input,
	images: ImageContent[],
	request: system_one_request,
): void {
	if (input === 'images') {
		if (images.length > MAX_DATA_URL_IMAGES)
			throw new Error(
				`${label} accepts at most ${MAX_DATA_URL_IMAGES} images for ${model.id}, got ${images.length}`,
			);

		request.images = images.map((image) => {
			if (!DATA_URL_TYPES.has(image.mimeType))
				throw new Error(
					`${label} accepts PNG, JPEG, and WebP images for ${model.id}, got ${image.mimeType}`,
				);

			return `data:${image.mimeType};base64,${image.data}`;
		});

		return;
	}

	if (input === 'state-image-urls') {
		// The host validates the images against the model that serves the request.
		request.state = [
			...images.map((image) => ({
				type: 'image_url',
				image_url: {
					url: `data:${image.mimeType};base64,${image.data}`,
				},
			})),
			request.state,
		];

		return;
	}

	const assets: Record<string, system_one_asset> = {};

	images.forEach((image, index) => {
		const format = ASSET_FORMATS.get(image.mimeType);

		if (!format)
			throw new Error(
				`${label} accepts PNG and JPEG images for ${model.id}, got ${image.mimeType}`,
			);

		assets[`<image-${index + 1}>`] = {
			type: 'image',
			format,
			data_base64: image.data,
		};
	});

	request.assets = assets;
	// Every asset must be referenced from the request. The names go before the
	// state, where the service also places its images.
	request.state = [...Object.keys(assets), request.state];
}

/** Maps public `bool` questions to the wire-level `noul` type. */
function wire_request(
	context: ClassifierContext,
): system_one_request {
	const questions: Record<string, system_one_question> = {};

	for (const [id, question] of Object.entries(context.questions))
		questions[id] =
			question.type === 'bool'
				? { ...question, type: 'noul' }
				: question;

	return { state: context.state, questions };
}

function compat_image_input(
	model: ClassifierModel,
): image_input | undefined {
	const value = model.compat?.imageInput;

	return value === 'assets' ||
		value === 'images' ||
		value === 'state-image-urls'
		? value
		: undefined;
}

function compat_opt_in(model: ClassifierModel): boolean | undefined {
	const value = model.compat?.sendImageOptInHeader;

	return is_boolean(value) ? value : undefined;
}

function probabilities<T>(
	label: string,
	value: T,
	id: string,
): Record<string, number> {
	if (!is_object(value))
		throw new Error(
			`${label} returned invalid probabilities for ${id}`,
		);

	const entries = Object.entries(value).map(
		([choice, probability]) =>
			[
				choice,
				required_number(
					label,
					probability,
					`probability for ${id}.${choice}`,
				),
			] as const,
	);

	return Object.fromEntries(entries);
}

function parse_answer(
	label: string,
	id: string,
	question: ClassifierQuestion,
	answer: WireObject,
): ClassifierAnswer {
	if (question.type === 'choice') {
		const choice = answer.choice;

		if (answer.type !== 'choice' || !is_string(choice))
			throw new Error(
				`${label} did not return a choice answer for ${id}`,
			);

		return {
			type: 'choice',
			choice,
			probabilities: probabilities(label, answer.probabilities, id),
			confidence: required_number(
				label,
				answer.confidence,
				`confidence for ${id}`,
			),
		};
	}

	if (question.type === 'score') {
		if (answer.type !== 'score')
			throw new Error(
				`${label} did not return a score answer for ${id}`,
			);

		return {
			type: 'score',
			score: required_number(label, answer.score, `score for ${id}`),
			confidence: required_number(
				label,
				answer.confidence,
				`confidence for ${id}`,
			),
		};
	}

	if (answer.type !== 'noul')
		throw new Error(
			`${label} did not return a bool answer for ${id}`,
		);

	return {
		type: 'bool',
		probability: required_number(
			label,
			answer.noul,
			`probability for ${id}`,
		),
	};
}

function parse_answers<T>(
	label: string,
	value: T,
	context: ClassifierContext,
): Record<string, ClassifierAnswer> {
	if (!is_object(value))
		throw new Error(`${label} returned an unexpected response`);

	const answers: [string, ClassifierAnswer][] = [];

	for (const [id, question] of Object.entries(context.questions)) {
		const answer = value[id];

		if (!is_object(answer))
			throw new Error(`${label} did not return an answer for ${id}`);

		answers.push([id, parse_answer(label, id, question, answer)]);
	}

	return Object.fromEntries(answers);
}

function valid_cost<T>(value: T): number | undefined {
	return is_number(value) && value >= 0 ? value : undefined;
}

/**
 * OpenRouter reports what it billed: the gateway fee alone for a request it
 * forwarded, plus the upstream cost when the key brought its own provider
 * credentials. That total replaces the catalog estimate.
 */
function apply_reported_cost<T>(usage: Usage, reported: T): void {
	if (!is_object(reported)) return;

	const billed = valid_cost(reported.cost);

	if (billed === undefined) return;

	if (reported.is_byok === false) {
		usage.cost.total = billed;
		usage.cost.totalFromProvider = true;

		return;
	}

	if (reported.is_byok !== true) return;

	const details = is_object(reported.cost_details)
		? reported.cost_details
		: undefined;

	if (!details) return;

	let upstream: number | undefined;

	if (details.upstream_inference_cost === null) {
		const prompt = valid_cost(details.upstream_inference_prompt_cost);

		const completions = valid_cost(
			details.upstream_inference_completions_cost,
		);

		upstream =
			prompt === undefined || completions === undefined
				? undefined
				: prompt + completions;
	} else upstream = valid_cost(details.upstream_inference_cost);

	if (upstream === undefined) return;

	usage.cost.total = billed + upstream;
	usage.cost.totalFromProvider = true;
}

/** Runs one System One classification over the transport that serves `model.api`. */
export async function classify_system_one(
	model: ClassifierModel,
	context: ClassifierContext,
	options: SimpleStreamOptions,
): Promise<ClassifierResult> {
	const transport = transports.get(model.api);

	if (!transport) return unsupported(model);

	const result = result_for(model);

	return finish(
		result,
		options,
		async () => {
			const request = wire_request(context);
			const extra_headers: Record<string, string> = {};
			const images = context.images ?? [];

			if (images.length > 0) {
				if (!model.input.includes('image'))
					throw new Error(
						`${transport.label} does not support image input for ${model.id}`,
					);

				const detected = transport.detect(model);

				const input =
					compat_image_input(model) ?? detected.image_input;

				add_images(transport.label, model, input, images, request);

				if (compat_opt_in(model) ?? detected.opt_in_header)
					extra_headers[OPT_IN_HEADER] = 'true';
			}

			const body = await post_classifier(
				transport.label,
				transport.url(model, options),
				model,
				transport.payload(model, request),
				options,
				extra_headers,
			);

			const output = transport.output(body);

			const response_id = text_of(output.id);

			if (response_id !== undefined) result.responseId = response_id;

			// Set before parsing answers: a request with malformed answers was billed.
			const usage = token_usage(output.usage, model);

			if (usage) {
				if (is_openrouter(model))
					apply_reported_cost(usage, output.usage);

				result.usage = usage;
			}

			result.answers = parse_answers(
				transport.label,
				output.answers,
				context,
			);
		},
		(cause) => describe_error(cause, transport.label),
	);
}
