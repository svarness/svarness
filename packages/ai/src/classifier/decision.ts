/**
 * The canonical decision protocol: one `POST <baseUrl>/decision` of
 * `{ model, context, options }`, answered with `{ answers, usage?,
 * responseId? }`. Every answer is checked against the question that asked for
 * it — known choice, known probability keys, score inside the criteria range,
 * probabilities between 0 and 1 — because a caller acts on the answer directly.
 */
import type {
	ClassifierAnswer,
	ClassifierContext,
	ClassifierModel,
	ClassifierQuestion,
	ClassifierResult,
	ImageContent,
	JsonObject,
	SimpleStreamOptions,
} from '../types.ts';
import {
	is_object,
	is_string,
	text_of,
	type WireObject,
} from '../wire-values.ts';
import {
	canonical_usage,
	describe_error,
	endpoint,
	finish,
	post_classifier,
	required_number,
	result_for,
	unit_interval,
	unsupported,
} from './shared.ts';

const LABEL = 'Pi Decision';
const API = 'pi-decision';

/** The state a canonical request carries, with the images it judges it by. */
type decision_context = {
	state: JsonObject;
	images?: ImageContent[];
	questions: Record<string, ClassifierQuestion>;
};

/** One canonical decision request, as the protocol reads it. */
type decision_request = {
	model: string;
	context: decision_context;
	options?: { sessionId: string };
};

function parse_probabilities<T>(
	value: T,
	id: string,
	criteria: Record<string, string>,
): Record<string, number> {
	if (!is_object(value))
		throw new Error(
			`${LABEL} returned invalid probabilities for ${id}`,
		);

	const entries = Object.entries(value).map(
		([choice, probability]) => {
			if (!Object.hasOwn(criteria, choice))
				throw new Error(
					`${LABEL} returned unknown choice "${choice}" in probabilities for ${id}`,
				);

			return [
				choice,
				unit_interval(
					LABEL,
					probability,
					`probability for ${id}.${choice}`,
				),
			] as const;
		},
	);

	return Object.fromEntries(entries);
}

function parse_answer(
	id: string,
	question: ClassifierQuestion,
	answer: WireObject,
): ClassifierAnswer {
	if (question.type === 'choice') {
		const choice = answer.choice;

		if (answer.type !== 'choice' || !is_string(choice))
			throw new Error(
				`${LABEL} did not return a choice answer for ${id}`,
			);

		if (!Object.hasOwn(question.criteria, choice))
			throw new Error(
				`${LABEL} returned unknown choice "${choice}" for ${id}`,
			);

		return {
			type: 'choice',
			choice,
			probabilities: parse_probabilities(
				answer.probabilities,
				id,
				question.criteria,
			),
			confidence: unit_interval(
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

		const score = required_number(
			LABEL,
			answer.score,
			`score for ${id}`,
		);

		const max_score = Math.max(0, question.criteria.length - 1);

		if (score < 0 || score > max_score)
			throw new Error(
				`${LABEL} returned out-of-range score for ${id}: ${score}`,
			);

		return {
			type: 'score',
			score,
			confidence: unit_interval(
				LABEL,
				answer.confidence,
				`confidence for ${id}`,
			),
		};
	}

	if (answer.type !== 'bool')
		throw new Error(
			`${LABEL} did not return a bool answer for ${id}`,
		);

	return {
		type: 'bool',
		probability: unit_interval(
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
	if (!is_object(value))
		throw new Error(`${LABEL} returned an unexpected response`);

	const answers: [string, ClassifierAnswer][] = [];

	for (const [id, question] of Object.entries(context.questions)) {
		if (!Object.hasOwn(value, id))
			throw new Error(`${LABEL} did not return an answer for ${id}`);

		const answer = value[id];

		if (!is_object(answer))
			throw new Error(
				`${LABEL} returned an invalid answer for ${id}`,
			);

		answers.push([id, parse_answer(id, question, answer)]);
	}

	return Object.fromEntries(answers);
}

/** One classification through the canonical decision protocol. */
export async function classify_decision(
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
			const images = context.images ?? [];

			if (images.length > 0 && !model.input.includes('image'))
				throw new Error(
					`${LABEL} model ${model.id} does not support image input`,
				);

			const wire_context: decision_context = {
				state: context.state,
				questions: context.questions,
			};

			if (images.length > 0) wire_context.images = images;

			const request: decision_request = {
				model: model.id,
				context: wire_context,
			};

			if (options.sessionId !== undefined)
				request.options = { sessionId: options.sessionId };

			const body = await post_classifier(
				LABEL,
				endpoint(model.baseUrl, 'decision'),
				model,
				request,
				options,
			);

			const response_id = text_of(body.responseId);

			if (response_id !== undefined) result.responseId = response_id;

			const usage = canonical_usage(body.usage, model);

			if (usage) result.usage = usage;

			result.answers = parse_answers(body.answers, context);
		},
		(cause) => describe_error(cause, LABEL),
	);
}
