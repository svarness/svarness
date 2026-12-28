import type {
	HarnessApi,
	ExtensionForm,
	ExtensionJsonObject,
	ExtensionQuestion,
	ExtensionSelection,
	ExtensionTool,
	ExtensionToolResult,
} from 'svarness';

function parse_ask(args: ExtensionJsonObject, form: ExtensionForm) {
	const group = 'questions' in args;

	if (group && Object.keys(args).length !== 1)
		return { problem: 'Send questions alone.' };

	const parsed = form.parse(group ? args.questions : [args]);

	if ('problem' in parsed) return parsed;

	if (group && parsed.questions.length < 2)
		return { problem: 'Send at least two questions together.' };

	if (parsed.questions.some((item) => !item.options))
		return { problem: 'Provide options for each question.' };

	return parsed;
}

function ask_result(
	items: readonly ExtensionQuestion[],
	answers: readonly ExtensionSelection[] | undefined,
	form: ExtensionForm,
): ExtensionToolResult {
	if (answers && items.length > 1) {
		const selections = answers.map((answer) =>
			form.selection(answer),
		);

		const results = items.map(({ question }, i) => ({
			question,
			picked: answers[i].picked,
			text: selections[i].text,
		}));

		return {
			text: JSON.stringify(results),
			shown: results
				.map(
					(item, i) =>
						`> **${item.question}** ${selections[i].label}`,
				)
				.join('\n'),
		};
	}

	const asked = items
		.map(({ question }) => `> **Asked:** ${question}`)
		.join('\n');

	if (!answers)
		return {
			text:
				items.length === 1
					? 'The user dismissed the question without answering. That is not a refusal or an approval. Carry on, and do not ask it again unless they ask.'
					: 'The user dismissed the whole form. No answers were submitted. Carry on without asking again.',
			shown: `${asked}\n> *Dismissed*`,
		};
	const [answer] = answers;
	const { text, label } = form.selection(answer);

	return {
		text: [
			answer.picked.length
				? `The user chose: ${answer.picked.join('; ')}.`
				: '',
			text ? `The user typed: ${text}` : '',
		]
			.filter(Boolean)
			.join('\n'),
		shown: `${asked}\n> **Answered:** ${label}`,
	};
}

const question_fields = (max_options: number) => ({
	question: { type: 'string', description: 'The question to show.' },
	options: {
		type: 'array',
		minItems: 1,
		maxItems: max_options,
		items: {
			type: 'object',
			properties: {
				label: { type: 'string' },
				description: { type: 'string' },
			},
			required: ['label'],
			additionalProperties: false,
		},
	},
	multi_select: {
		type: 'boolean',
		description: 'Allow several choices. Default false.',
	},
	free_text: {
		type: 'boolean',
		description: 'Allow a typed answer. Default true.',
	},
});

type QuestionApi = Pick<
	HarnessApi,
	'interactive' | 'register_tool' | 'ui'
> & {
	helpers: Pick<HarnessApi['helpers'], 'form'>;
};

export default function register_questions(api: QuestionApi) {
	if (api.interactive) api.register_tool(ask_user_tool(api));
}

function ask_user_tool(api: QuestionApi): ExtensionTool {
	const { form } = api.helpers;
	const { max_options, max_questions } = form;
	const fields = question_fields(max_options);

	return {
		name: 'ask_user',
		description: `Offer a short list for a concrete choice only the user can make. Send question and options for one choice, or questions alone for 2 to ${max_questions} independent questions reviewed and submitted together. Ask dependent questions separately. Give the complete list; add descriptions only when labels are unclear. Do not ask for approval of requested work, invent choices or use this for exploratory conversation. On dismissal carry on without an answer.`,
		parameters: {
			type: 'object',
			properties: {
				...fields,
				questions: {
					type: 'array',
					minItems: 2,
					maxItems: max_questions,
					items: {
						type: 'object',
						properties: {
							...fields,
							title: {
								type: 'string',
								description: 'Short tab label, e.g. Database.',
							},
						},
						required: ['question', 'options'],
						additionalProperties: false,
					},
				},
			},
			additionalProperties: false,
		},
		async run(args, signal) {
			const parsed = parse_ask(args, form);

			if ('problem' in parsed)
				return {
					text: `Invalid ask_user arguments: ${parsed.problem}`,
					is_error: true,
				};
			const { questions } = parsed;

			const answers = signal.aborted
				? undefined
				: await api.ui(signal).form(questions, { queue: false });

			if (!answers && signal.aborted)
				return {
					text: 'The turn was stopped before the user answered.',
				};

			return ask_result(questions, answers, form);
		},
	};
}
