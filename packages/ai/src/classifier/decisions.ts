/**
 * OpenAI's Decisions API: `POST <baseUrl>/decisions` with
 * `{ model, input, questions }`. The state travels as JSON text; with images
 * the input becomes one user message holding the state and `input_image` data
 * URLs. Questions map to the Decisions types `choice`, `score` and
 * `predicate`; a predicate carries no criteria, so what true and false mean
 * joins its instructions instead.
 */
import type {
	ClassifierAnswer,
	ClassifierBoolQuestion,
	ClassifierContext,
	ClassifierModel,
	ClassifierQuestion,
	ClassifierResult,
	JsonValue,
	SimpleStreamOptions,
} from '../types.ts';
import {
	is_object,
	is_string,
	type WireObject,
} from '../wire-values.ts';
import { HttpError } from '../wire.ts';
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

const LABEL = 'OpenAI Decisions';
const API = 'openai-decisions';

/** The endpoint accepts at most this many image parts per request. */
const MAX_IMAGES = 128;

/** A choice question as the Decisions API reads it. */
type decisions_choice_question = {
	type: 'choice';
	name: string;
	instructions: string;
	choices: { value: string; description?: string }[];
};

/** A score question as the Decisions API reads it. */
type decisions_score_question = {
	type: 'score';
	name: string;
	instructions: string;
	levels: { label: string }[];
};

/** A bool question as the Decisions API reads it: a predicate. */
type decisions_predicate_question = {
	type: 'predicate';
	name: string;
	instructions: string;
};

type decisions_question =
	| decisions_choice_question
	| decisions_score_question
	| decisions_predicate_question;

function predicate_instructions(
	question: ClassifierBoolQuestion,
): string {
	const meanings = [
		question.criteria.true
			? `True means: ${question.criteria.true}`
			: '',
		question.criteria.false
			? `False means: ${question.criteria.false}`
			: '',
	].filter(Boolean);

	return meanings.length > 0
		? `${question.instructions}\n\n${meanings.join('\n')}`
		: question.instructions;
}

function wire_question(
	name: string,
	question: ClassifierQuestion,
): decisions_question {
	if (question.type === 'choice')
		return {
			type: 'choice',
			name,
			instructions: question.instructions,
			choices: Object.entries(question.criteria).map(
				([value, description]) =>
					description ? { value, description } : { value },
			),
		};

	if (question.type === 'score')
		return {
			type: 'score',
			name,
			instructions: question.instructions,
			levels: question.criteria.map((label) => ({ label })),
		};

	return {
		type: 'predicate',
		name,
		instructions: predicate_instructions(question),
	};
}

function wire_input(context: ClassifierContext): JsonValue {
	const state = JSON.stringify(context.state);
	const images = context.images ?? [];

	if (images.length === 0) return state;

	if (images.length > MAX_IMAGES)
		throw new Error(
			`${LABEL} accepts at most ${MAX_IMAGES} images, got ${images.length}`,
		);

	return [
		{
			role: 'user',
			content: [
				{ type: 'input_text', text: state },
				...images.map((image) => ({
					type: 'input_image',
					image_url: `data:${image.mimeType};base64,${image.data}`,
				})),
			],
		},
	];
}

function choice_probabilities<T>(
	value: T,
	id: string,
): Record<string, number> {
	if (!Array.isArray(value))
		throw new Error(
			`${LABEL} returned invalid probabilities for ${id}`,
		);

	const entries = value.map((entry) => {
		const choice = is_object(entry) ? entry.value : undefined;

		if (!is_string(choice))
			throw new Error(
				`${LABEL} returned invalid probabilities for ${id}`,
			);

		return [
			choice,
			required_number(
				LABEL,
				entry.probability,
				`probability for ${id}.${choice}`,
			),
		] as const;
	});

	return Object.fromEntries(entries);
}

function parse_answer(
	id: string,
	question: ClassifierQuestion,
	answer: WireObject,
): ClassifierAnswer {
	if (answer.type === 'refusal')
		throw new Error(`${LABEL} refused to answer ${id}`);

	if (question.type === 'choice') {
		const choice = answer.choice;

		if (answer.type !== 'choice' || !is_string(choice))
			throw new Error(
				`${LABEL} did not return a choice answer for ${id}`,
			);

		return {
			type: 'choice',
			choice,
			probabilities: choice_probabilities(answer.probabilities, id),
			confidence: required_number(
				LABEL,
				answer.confidence,
				`confidence for ${id}`,
			),
		};
	}

	if (question.type === 'score') {
		if (answer.type !== 'score')
			throw new Error(
				`${LABEL} did not return a score answer for ${id}`,
			);

		return {
			type: 'score',
			score: required_number(LABEL, answer.score, `score for ${id}`),
			confidence: required_number(
				LABEL,
				answer.confidence,
				`confidence for ${id}`,
			),
		};
	}

	if (answer.type !== 'predicate')
		throw new Error(
			`${LABEL} did not return a predicate answer for ${id}`,
		);

	return {
		type: 'bool',
		probability: required_number(
			LABEL,
			answer.probability,
			`probability for ${id}`,
		),
	};
}

function parse_answers<T>(
	value: T,
	context: ClassifierContext,
): Record<string, ClassifierAnswer> {
	if (!Array.isArray(value))
		throw new Error(`${LABEL} returned an unexpected response`);

	const by_name = new Map<string, WireObject>();

	for (const answer of value) {
		if (!is_object(answer)) continue;

		const name = answer.name;

		if (is_string(name)) by_name.set(name, answer);
	}

	const answers: [string, ClassifierAnswer][] = [];

	for (const [id, question] of Object.entries(context.questions)) {
		const answer = by_name.get(id);

		if (!answer)
			throw new Error(`${LABEL} did not return an answer for ${id}`);

		answers.push([id, parse_answer(id, question, answer)]);
	}

	return Object.fromEntries(answers);
}

/**
 * The gateway in front of api.openai.com answers 504 with an HTML page once a
 * request runs past its limit, and very large inputs reach it again on every
 * retry, so that status keeps its own explanation.
 */
function decisions_error(cause: unknown): string {
	if (cause instanceof HttpError && cause.status === 504)
		return `${LABEL} error (504): the request timed out at the gateway; very large inputs exceed its time limit`;

	return describe_error(cause, LABEL);
}

/** One classification through the Decisions API. */
export async function classify_decisions(
	model: ClassifierModel,
	context: ClassifierContext,
	options: SimpleStreamOptions,
): Promise<ClassifierResult> {
	if (model.api !== API) return unsupported(model);

	const result = result_for(model);

	return finish(
		result,
		options,
		async () => {
			const body = await post_classifier(
				LABEL,
				endpoint(model.baseUrl, 'decisions'),
				model,
				{
					model: model.id,
					input: wire_input(context),
					questions: Object.entries(context.questions).map(
						([id, question]) => wire_question(id, question),
					),
				},
				options,
			);

			// Set before parsing answers: a request with refused or malformed
			// answers was still billed.
			const usage = token_usage(body.usage, model);

			if (usage) result.usage = usage;

			result.answers = parse_answers(body.answers, context);
		},
		decisions_error,
	);
}
